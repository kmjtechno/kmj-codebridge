#!/usr/bin/env python3
"""Candidate one-time enrollment. Requires protected review and explicit owner apply."""
import argparse
import grp
import hashlib
import os
from pathlib import Path
import pwd
import socket
import stat
import subprocess
import sys
import types
import tempfile

ROOT = Path("/usr/local/libexec/kmj-autoops")
STATE = Path("/var/lib/kmj-autoops")
UNITS = Path("/etc/systemd/system")
policy = None

SOCKET = 'kmj-autoops-request.socket'
TEMPLATE = 'kmj-autoops-request@.service'
SOURCE_TEMPLATE = 'kmj-autoops-request-template.service'
SOCKET_PATH = Path('/run/kmj-autoops-request.sock')
FILES = {
    'autoops_fixed_dispatch.py': (ROOT / 'fixed_dispatch.py', '31948c7e4dc51d635d1c255ea36601d1bb351425f8f05845f2e8d08d21f703f2'),
    'autoops_fixed_client.py': (Path('/usr/local/libexec/kmj-autoops-client.py'), '682da797d45b8457f81962ab0f24597fc244eb1ac904d55dbaa96ab04d20b2ab'),
    SOCKET: (UNITS / SOCKET, 'df0ad6335555afc036aaa5442324cd21416dabcc034dcf4fdb29ce99837f749f'),
    SOURCE_TEMPLATE: (UNITS / TEMPLATE, '1bdfb8e17f8097f5f4f2a7d3618430f560ca9c97205145f3606aa34f77df03ef'),
}

class EnrollmentBlocked(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise EnrollmentBlocked(reason)


def trusted_bytes(path, expected):
    for directory in (path.parent, *path.parent.parents):
        s = directory.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022, 'UNTRUSTED_ENROLLMENT_DIRECTORY')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        s = os.fstat(f.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and not s.st_mode & 0o7022 and 0 < s.st_size <= 32768, 'UNTRUSTED_ENROLLMENT_SOURCE')
        raw = f.read(32769)
        require(hashlib.sha256(raw).hexdigest() == expected, 'ENROLLMENT_SOURCE_HASH_MISMATCH')
        return raw


def load_verified_policy(source):
    name = 'autoops_fixed_dispatch.py'
    raw = trusted_bytes(source / name, FILES[name][1])
    module = types.ModuleType('_verified_autoops_dispatch')
    # Compile only the exact independently pinned bytes, not an imported
    # neighbor or any user-controlled request. Works with python -I -B.
    exec(compile(raw, str(source / name), 'exec'), module.__dict__)
    return module

def create(path, raw):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o644)
    identity = os.fstat(fd)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(raw); f.flush(); os.fchmod(f.fileno(), 0o644); os.fsync(f.fileno())
    except BaseException:
        found = path.lstat()
        if (found.st_dev, found.st_ino) == (identity.st_dev, identity.st_ino):
            path.unlink()
        raise

def exact_files(data):
    for path, raw in data.items():
        policy.need(trusted_bytes(path, hashlib.sha256(raw).hexdigest()) == raw, 'EXISTING_ENROLLMENT_DIFFERS')

def effective_unit_check():
    common = ('LoadState', 'FragmentPath', 'DropInPaths', 'NeedDaemonReload')
    probe = 'kmj-autoops-request@identity-probe.service'
    s = policy.read(SOCKET, common + ('Accept', 'Listen', 'SocketUser', 'SocketGroup', 'SocketMode'))
    t = policy.read(probe, common + ('User', 'Group', 'StandardInput', 'NoNewPrivileges', 'ProtectSystem'))
    for expected, data in ((SOCKET, s), (TEMPLATE, t)):
        policy.need(data['LoadState'] == 'loaded' and data['FragmentPath'] == str(UNITS / expected) and data['DropInPaths'] == '' and data['NeedDaemonReload'] == 'no', 'ENROLLMENT_UNIT_IDENTITY_UNVERIFIED')
    policy.need(s['Accept'] == 'yes' and s['Listen'] == str(SOCKET_PATH) + ' (Stream)' and s['SocketUser'] == 'root' and s['SocketGroup'] == 'kmjdev' and s['SocketMode'] == '0660', 'SOCKET_EFFECTIVE_POLICY_UNVERIFIED')
    policy.need(t['User'] == 'root' and t['Group'] == 'root' and t['StandardInput'] == 'socket' and t['NoNewPrivileges'] == 'yes' and t['ProtectSystem'] == 'strict', 'SERVICE_EFFECTIVE_POLICY_UNVERIFIED')


def socket_readback():
    effective_unit_check()
    policy.need(policy.run(['is-enabled', SOCKET]).strip() == 'enabled', 'SOCKET_NOT_ENABLED')
    policy.need(policy.run(['is-active', SOCKET]).strip() == 'active', 'SOCKET_NOT_ACTIVE')
    s = SOCKET_PATH.lstat()
    policy.need(stat.S_ISSOCK(s.st_mode) and s.st_uid == 0 and s.st_gid == grp.getgrnam('kmjdev').gr_gid and stat.S_IMODE(s.st_mode) == 0o660, 'SOCKET_IDENTITY_UNVERIFIED')

def unit_files_absent(result):
    return (result.returncode in (0, 1) and not result.stdout.strip()
            and not result.stderr.strip())


def install(apply):
    global policy
    require(os.geteuid() == 0 and socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'WRONG_HOST_OR_USER')
    os.umask(0o077)
    source = Path(__file__).absolute().parent
    policy = load_verified_policy(source)
    policy.verify_pins()
    for path in (policy.STATE, policy.ROOT, policy.UNITS, SOCKET_PATH.parent):
        policy.trusted_dir(path)
    user = pwd.getpwnam('kmjdev')
    group = grp.getgrnam('kmjdev')
    policy.need(user.pw_uid != 0 and group.gr_gid != 0 and (user.pw_gid == group.gr_gid or user.pw_name in group.gr_mem), 'DEVELOPMENT_IDENTITY_NOT_VERIFIED')
    t = policy.read(policy.TIMER, policy.T_FIELDS)
    s = policy.read(policy.SERVICE, policy.S_FIELDS)
    policy.verify_units(t, s)
    data = {dest: trusted_bytes(source / name, sha) for name, (dest, sha) in FILES.items()}
    existing = [os.path.lexists(p) for p in data]
    if any(existing):
        policy.need(all(existing), 'PARTIAL_ENROLLMENT_REVIEW_REQUIRED')
        exact_files(data); socket_readback(); print('FIXED_DISPATCH_ENROLLMENT=ALREADY_ACTIVE'); return
    policy.need(not os.path.lexists(SOCKET_PATH), 'SOCKET_PATH_COLLISION')
    # systemctl returns exit 1 for an empty --no-legend unit-file listing on
    # some supported systems. That is safe only with no stderr or stdout.
    listed = subprocess.run(
        ['/usr/bin/systemctl', 'list-unit-files', '--no-legend', '--no-pager',
         SOCKET, 'kmj-autoops-request@*.service'],
        env=policy.ENV, capture_output=True, text=True, timeout=15,
    )
    policy.need(unit_files_absent(listed), 'UNIT_COLLISION_OR_UNKNOWN')
    # The tracked source uses a Windows-safe name. Stage the EXACT verified
    # bytes with the required systemd template filename only in a private
    # ephemeral root directory for preflight; never include @ in the archive.
    with tempfile.TemporaryDirectory(prefix='kmj-autoops-unit-check-', dir='/root') as scratch:
        check = Path(scratch)
        for unit in (SOCKET, TEMPLATE):
            target = check / unit
            raw = data[UNITS / unit]
            with target.open('xb') as out:
                out.write(raw)
        subprocess.run(
            ['/usr/bin/systemd-analyze', 'verify', str(check / SOCKET),
             str(check / TEMPLATE)],
            env=policy.ENV, check=True, timeout=30,
        )
    if not apply:
        print('FIXED_DISPATCH_ENROLLMENT=READY_READ_ONLY'); return
    made = []
    attempted = False
    try:
        for path, raw in data.items():
            create(path, raw); made.append(path)
        exact_files(data)
        policy.run(['daemon-reload'])
        effective_unit_check()
        attempted = True
        policy.run(['enable','--now',SOCKET], timeout=30)
        socket_readback()
        print('FIXED_DISPATCH_ENROLLMENT=SOCKET_ACTIVE_FIRST_REQUEST_UNVERIFIED')
    except BaseException:
        if attempted:
            try: policy.run(['disable','--now',SOCKET], timeout=30)
            except (OSError, subprocess.SubprocessError): pass
            print('FIXED_DISPATCH_ENROLLMENT=RETAINED_REVIEW_REQUIRED')
        else:
            for path in reversed(made):
                if trusted_bytes(path,hashlib.sha256(data[path]).hexdigest()) == data[path]: path.unlink()
            policy.run(['daemon-reload'])
        raise

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--confirm-owner-fixed-job-enrollment', action='store_true')
    args = parser.parse_args()
    try:
        require(args.apply == args.confirm_owner_fixed_job_enrollment,'OWNER_CONFIRMATION_REQUIRED')
        install(args.apply)
    except Exception as error:
        expected = isinstance(error, EnrollmentBlocked) or (policy is not None and isinstance(error, policy.Blocked))
        print('FIXED_DISPATCH_BLOCKER=' + (str(error) if expected else type(error).__name__))
        sys.exit(2)
