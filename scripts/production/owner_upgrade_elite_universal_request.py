#!/usr/bin/env python3
"""Owner-only exact successor installation for the existing universal one-click dispatcher.

Default is a read-only local plan. Derive the fixed pinned successor from
the enrolled predecessor, or accept an independently reviewed exact local copy. No network, shell, signing, service/timer,
policy, release state or production pointer operation is performed.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import socket
import stat
import tempfile

ROOT = Path('/usr/local/libexec/kmj-fast-release')
TARGET = ROOT / 'elite_fast_release_v2.py'
WRAPPER = Path('/usr/local/sbin/kmj-one-click-release')
WRAPPER_BYTES = (b'#!/bin/sh\nexec /usr/bin/python3 -I -B '
                 b'/usr/local/libexec/kmj-fast-release/elite_fast_release_v2.py "$@"\n')
MARKERS = (
    Path('/etc/kmj-codebridge-release/artifact-v3-policy.json'),
    Path('/var/lib/kmj-codebridge-release/artifact-v3-state.json'),
    Path('/var/lib/kmj-codebridge-signer/.local/state/kmj-codebridge/auto-sign/release-sequence-ledger-v3.json'),
)
OLD = 'ba82d12ce71542d75982ba3e4065f87b24b687ee2c2eab8ff88285a6bfc29fb1'
NEW = 'a58ff7e242d99dd7f33e2cfcb608c08ef7612a35b84777d3873553047e9983fe'
BEFORE = """    require(timer == 'ACTIVE', 'V3_AUTOMATIC_CONTROLLER_NOT_ACTIVE')
    raise Blocked('V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE')
"""

AFTER = """    require(timer == 'ACTIVE', 'V3_AUTOMATIC_CONTROLLER_NOT_ACTIVE')
    # The existing V3 controller follows its own enrolled main policy.
    # Never pretend that a request with a pinned SHA can bind that controller.
    require(sha is None, 'V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE')
    require(record is not None and record['phase'] in ('idle', 'live'),
            'V3_TRANSACTION_REQUIRES_EXISTING_CONTROLLER_RECOVERY')
    env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'SYSTEMD_PAGER': 'cat'}
    unit = 'kmj-codebridge-artifact-release-v3.service'
    bound = subprocess.run(
        ['/usr/bin/systemctl', 'show', V3_TIMER, '-p', 'Unit', '--value'],
        capture_output=True, text=True, timeout=10, cwd='/', env=env, check=False)
    require(bound.returncode == 0 and bound.stdout.strip() == unit,
            'V3_TIMER_TARGET_UNVERIFIED')
    loaded = subprocess.run(
        ['/usr/bin/systemctl', 'show', unit, '-p', 'LoadState', '-p', 'NeedDaemonReload'],
        capture_output=True, text=True, timeout=10, cwd='/', env=env, check=False)
    require(loaded.returncode == 0 and
            sorted(loaded.stdout.splitlines()) == ['LoadState=loaded', 'NeedDaemonReload=no'],
            'V3_SERVICE_UNVERIFIED')
    invoke_fixed(['/usr/bin/systemctl', 'start', '--no-block', unit], 15, env)
    print('FAST_RELEASE=V3_REQUEST_ACCEPTED_NOT_LIVE_ATTESTED')
    print('CODEBRIDGE_REQUEST_SCOPE=ENROLLED_CURRENT_MAIN_POLICY_NOT_PINNED')
"""


LIMIT = 120000
CONFIRM = '--confirm-owner-reviewed-universal-request-upgrade'


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(st):
    return (st.st_dev, st.st_ino, st.st_uid, st.st_gid, st.st_mode,
            st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def trusted_parents(file, uid=0):
    need(file.is_absolute() and '..' not in file.parts,
         'DISPATCHER_UPGRADE_PATH_INVALID')
    for directory in reversed(file.parents):
        st = directory.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == uid and not st.st_mode & 0o022,
             'DISPATCHER_UPGRADE_PARENT_UNTRUSTED')


def snapshot(file, uid=0, mode=None):
    trusted_parents(file, uid)
    before = file.lstat()
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        opened = os.fstat(fd)
        need(stat.S_ISREG(opened.st_mode) and opened.st_uid == uid and
             opened.st_nlink == 1 and not opened.st_mode & 0o6022 and
             0 < opened.st_size <= LIMIT and identity(before) == identity(opened),
             'DISPATCHER_UPGRADE_FILE_UNTRUSTED')
        need(mode is None or stat.S_IMODE(opened.st_mode) == mode,
             'DISPATCHER_UPGRADE_FILE_MODE_UNEXPECTED')
        data = bytearray()
        while len(data) < opened.st_size:
            part = os.read(fd, opened.st_size - len(data))
            need(part, 'DISPATCHER_UPGRADE_FILE_CHANGED')
            data.extend(part)
        need(not os.read(fd, 1) and identity(opened) == identity(os.fstat(fd))
             == identity(file.lstat()), 'DISPATCHER_UPGRADE_FILE_CHANGED')
        return bytes(data), identity(opened)
    finally:
        os.close(fd)


def sync_dir(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exclusive(file, raw, mode, uid):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == uid and st.st_nlink == 1,
             'DISPATCHER_UPGRADE_STAGE_UNTRUSTED')
        offset = 0
        while offset < len(raw):
            n = os.write(fd, raw[offset:])
            need(n > 0, 'DISPATCHER_UPGRADE_SHORT_WRITE')
            offset += n
        os.fsync(fd)
    finally:
        os.close(fd)
    sync_dir(file.parent)
    observed = snapshot(file, uid, mode)
    need(observed[0] == raw, 'DISPATCHER_UPGRADE_STAGE_READBACK_FAILED')
    return observed


def v3_present(markers):
    # A malformed or dangling marker is still a legacy-authority fence.
    # Never parse, read, remove or repair policy, state or ledger here.
    found = False
    for marker in markers:
        try:
            marker.lstat()
            found = True
        except FileNotFoundError:
            pass
    return found


def transaction(target, wrapper, markers, source, *, apply=False,
                uid=0, old=OLD, new=NEW, wrapper_bytes=WRAPPER_BYTES):
    need(source is None or (source != target and source != wrapper),
         'DISPATCHER_UPGRADE_SOURCE_INVALID')
    before = snapshot(target, uid, 0o755)
    need(digest(before[0]) in (old, new), 'DISPATCHER_UPGRADE_PREDECESSOR_MISMATCH')
    if source is None:
        # Build only the exact pinned successor from the installed bytes.
        # No external program, download or writable source is consulted.
        raw = before[0]
        if digest(raw) != new:
            anchor = BEFORE.encode('utf-8')
            need(raw.count(anchor) == 1, 'DISPATCHER_UPGRADE_PATCH_ANCHOR_MISMATCH')
            raw = raw.replace(anchor, AFTER.encode('utf-8'))
        candidate = (raw, None)
    else:
        candidate = snapshot(source, uid)
    need(digest(candidate[0]) == new, 'DISPATCHER_UPGRADE_SUCCESSOR_MISMATCH')
    # Parse syntax without importing or executing any candidate code.
    compile(candidate[0], '<reviewed-dispatcher>', 'exec')
    launcher = snapshot(wrapper, uid, 0o755)
    need(launcher[0] == wrapper_bytes, 'DISPATCHER_UPGRADE_WRAPPER_MISMATCH')
    need(v3_present(markers), 'DISPATCHER_UPGRADE_V3_FENCE_REQUIRED')
    need(digest(before[0]) in (old, new), 'DISPATCHER_UPGRADE_PREDECESSOR_MISMATCH')
    if digest(before[0]) == new:
        return 'ALREADY_INSTALLED'
    if not apply:
        return 'DRY_RUN_UNCHANGED'

    # Cooperative lock on the fixed trusted directory inode; no new shared
    # lock file or legacy lock changes. Owner must quiesce other dispatcher
    # invocations; this cannot serialize unrelated root processes.
    fd = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked('DISPATCHER_UPGRADE_BUSY') from None

        def guard():
            opened = os.fstat(fd)
            current = target.parent.lstat()
            need((opened.st_dev, opened.st_ino) == (current.st_dev, current.st_ino)
                 and stat.S_ISDIR(current.st_mode) and current.st_uid == uid
                 and not current.st_mode & 0o022,
                 'DISPATCHER_UPGRADE_DIRECTORY_CHANGED')
            need(snapshot(target, uid, 0o755) == before and
                 snapshot(wrapper, uid, 0o755) == launcher and
                 (source is None or snapshot(source, uid) == candidate) and
                 v3_present(markers),
                 'DISPATCHER_UPGRADE_BASELINE_CHANGED')

        guard()
        stage = Path(tempfile.mkdtemp(prefix='.dispatcher-v3-upgrade-', dir=target.parent))
        os.chmod(stage, 0o700)
        sync_dir(target.parent)
        backup = stage / 'dispatcher.original.py'
        saved = exclusive(backup, before[0], 0o600, uid)
        pending = stage / 'dispatcher.pending.py'
        staged = exclusive(pending, candidate[0], 0o755, uid)
        need(staged[1][0] == before[1][0], 'DISPATCHER_UPGRADE_FILESYSTEM_CHANGED')
        guard()
        need(snapshot(backup, uid, 0o600) == saved and
             snapshot(pending, uid, 0o755) == staged,
             'DISPATCHER_UPGRADE_STAGE_CHANGED')
        os.replace(pending, target)
        sync_dir(target.parent)
        sync_dir(stage)
        after = snapshot(target, uid, 0o755)
        need(after[0] == candidate[0] and after[1][:2] == staged[1][:2] and
             snapshot(wrapper, uid, 0o755) == launcher and
             snapshot(backup, uid, 0o600) == saved and v3_present(markers),
             'DISPATCHER_UPGRADE_READBACK_UNCERTAIN')
        # Never automatically restore an earlier dispatcher on a V3 host. Keep
        # the original bytes private for independently reviewed recovery.
        return 'UPGRADED_BACKUP_PRESERVED'
    finally:
        os.close(fd)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reviewed-local-source', type=Path,
                        help='optional exact successor; default builds from pinned installed predecessor')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument(CONFIRM, action='store_true')
    args = parser.parse_args(argv)
    need(os.geteuid() == 0 and socket.gethostname().split('.')[0].lower() == 'kmj-elite',
         'DISPATCHER_UPGRADE_ELITE_ROOT_REQUIRED')
    need(args.apply == args.confirm_owner_reviewed_universal_request_upgrade,
         'DISPATCHER_UPGRADE_OWNER_CONFIRMATION_REQUIRED')
    status = transaction(TARGET, WRAPPER, MARKERS, args.reviewed_local_source,
                         apply=args.apply)
    print('FAST_DISPATCHER_V3_UPGRADE=' + status)
    print('SIGNING=NOT_STARTED RELEASE=UNCHANGED SERVICE_TIMER_CHANGES=NONE')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (Blocked, OSError, ValueError, SyntaxError) as error:
        code = str(error) if isinstance(error, Blocked) else 'DISPATCHER_UPGRADE_LOCAL_FAILURE'
        print('FAST_DISPATCHER_V3_UPGRADE=BLOCKED:' + code)
        print('RECONCILE_BEFORE_RETRY=REQUIRED NO_AUTOMATIC_LEGACY_RESTORE')
        raise SystemExit(2)
