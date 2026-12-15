#!/usr/bin/env python3
"""KMJ-elite root installer and exact-incumbent migration for pinned fast release.

No services/timers, keys, approvals, production pointers, repository checkouts
or deployments are modified. `--inspect` is read-only. `--apply` requires an
owner consent marker and fetches exact immutable reviewed commit source only.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import fcntl
import os
from pathlib import Path
import re
import socket
import stat
import sys
import tempfile
import types
from urllib.parse import urlparse
from urllib.request import Request, urlopen

CODEBRIDGE_REPO = 'kmjtechno/kmj-codebridge'
CODEBRIDGE_OPERATOR = 'scripts/production/elite_fast_release.py'
# Change together with the reviewed program source. NEVER accept a caller hash.
OLD_OPERATOR_SHA256 = '0075d5b2a14036f4225eb6326abbd103e9696dec7f377c1f7f2ac383d0f78b0f'
CODEBRIDGE_OPERATOR_SHA256 = 'f1b0935c74f4d3ca4e76b03c88a8b1ed4572a55e6eb7ebdc5cab9e2b6fa18d03'
RECOVERY_FILE = 'scripts/production/owner-release-main-platform-recovery-v2.sh'
RECOVERY_SHA256 = '16f0338bd83e0e1fad1ca769f49ba704138561d9333ea3819998ad71ffd68357'
MAIN_COMMIT = '7d8cc8d9e5c5a3d94bcaad520674c1e596730470'
MAIN_FILE = 'scripts/operations/owner-release-main-platform.sh'
MAIN_SHA256 = '325b24d32ebcf01b42994276a7beb550ed72c69cb044f8ffab03db6f1e218cec'
ROOT = Path('/usr/local/libexec/kmj-fast-release')
APP = ROOT / 'elite_fast_release.py'
MAIN = ROOT / 'owner-release-main-platform.sh'
RECOVERY = ROOT / 'owner-release-main-platform-recovery-v2.sh'
BACKUP = ROOT / 'elite_fast_release.v1.py.backup'
WRAPPER = Path('/usr/local/sbin/kmj-fast-release')
WRAPPER_TEXT = ("#!/bin/sh\nexec /usr/bin/python3 -I -B "
                "/usr/local/libexec/kmj-fast-release/elite_fast_release.py \"$@\"\n")
SHA = re.compile(r'^[a-f0-9]{40}$')
CONFIRM = '--confirm-elite-root-reviewed-adapters-install'
SIGNED_CURRENT = Path('/opt/kmj-codebridge-stable/current')
SIGNED_LOCK = Path('/var/lib/kmj-codebridge-release/artifact-v3.lock')
SIGNED_VERIFIER = 'scripts/production/owner_align_elite_v3_supervisors_4c7d.py'
SIGNED_VERIFIER_BLOB = '5c8b0b386934d54b5d3f97292a35994db157d51a'
SIGNED_SELF = 'scripts/production/elite_fast_release_install.py'


class Blocked(Exception):
    pass


def require(value: bool, error: str) -> None:
    if not value:
        raise Blocked(error)


def root_elite() -> None:
    require(os.geteuid() == 0, 'ROOT_OWNER_REQUIRED')
    require(socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'ELITE_HOST_REQUIRED')


def pinned_bytes(url: str, expected_sha: str, size_limit: int) -> bytes:
    require(url.startswith('https://raw.githubusercontent.com/kmjtechno/') and
            re.fullmatch(r'[0-9a-f]{64}', expected_sha) is not None,
            'PINNED_SOURCE_URI_REQUIRED')
    request = Request(url, headers={'User-Agent': 'KMJ-Owner-Reviewed-Fast-Install-1.0'})
    try:
        with urlopen(request, timeout=20) as response:
            target = urlparse(response.geturl())
            require(target.scheme == 'https' and target.hostname == 'raw.githubusercontent.com',
                    'SOURCE_REDIRECT_REJECTED')
            data = response.read(size_limit + 1)
    except Blocked:
        raise
    except (OSError, TimeoutError, ValueError):
        raise Blocked('PINNED_SOURCE_UNAVAILABLE') from None
    require(100 <= len(data) <= size_limit, 'PINNED_SOURCE_SIZE_INVALID')
    require(hashlib.sha256(data).hexdigest() == expected_sha, 'PINNED_SOURCE_SHA_MISMATCH')
    return data


def safe_dir(folder: Path, create: bool = False) -> None:
    if not folder.exists() and not folder.is_symlink():
        require(create, 'REQUIRED_DIRECTORY_MISSING')
        folder.mkdir(mode=0o755)
    st = folder.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not (st.st_mode & 0o022),
            'ROOT_TRUST_DIR_UNSAFE')


def install_or_identical(target: Path, data: bytes, executable: bool = True) -> str:
    expected = hashlib.sha256(data).digest()
    if target.exists() or target.is_symlink():
        st = target.lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1 and
                not (st.st_mode & 0o022) and bool(st.st_mode & 0o100) == executable and
                st.st_size == len(data), 'EXISTING_FILE_UNTRUSTED')
        fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            old = b''
            while len(old) < st.st_size:
                part = os.read(fd, st.st_size - len(old))
                require(bool(part), 'EXISTING_FILE_SHORT_READ')
                old += part
        finally:
            os.close(fd)
        require(hashlib.sha256(old).digest() == expected, 'EXISTING_FILE_HASH_CONFLICT')
        return 'ALREADY_IDENTICAL'
    mode = 0o755 if executable else 0o644
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        offset = 0
        while offset < len(data):
            count = os.write(fd, data[offset:])
            require(count > 0, 'INSTALL_SHORT_WRITE')
            offset += count
        os.fsync(fd)
    finally:
        os.close(fd)
    # Verify expected bytes immediately after create. No overwrite/retry on mismatch.
    st = target.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1 and
            not st.st_mode & 0o022 and st.st_size == len(data),
            'INSTALLED_FILE_IDENTITY_INVALID')
    with open(target, 'rb') as f:
        require(hashlib.sha256(f.read()).digest() == expected, 'INSTALLED_FILE_HASH_MISMATCH')
    parent_fd = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(parent_fd)
    finally:
        os.close(parent_fd)
    return 'CREATED'


def protected_bytes(path: Path, limit=120000, private=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, 'rb') as stream:
        first = os.fstat(stream.fileno())
        require(stat.S_ISREG(first.st_mode) and first.st_uid == 0 and
                first.st_nlink == 1 and not first.st_mode & (0o7077 if private else 0o7022) and
                0 < first.st_size <= limit, 'UPGRADE_FILE_UNTRUSTED')
        data = stream.read(limit + 1)
        last = os.fstat(stream.fileno())
        current = path.lstat()
        def stamp(value):
            return (value.st_dev, value.st_ino, value.st_uid, value.st_mode,
                    value.st_nlink, value.st_size, value.st_ctime_ns, value.st_mtime_ns)
        require(len(data) == first.st_size and stamp(first) == stamp(last) == stamp(current),
                'UPGRADE_FILE_CHANGED')
        return data


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sync_verified_file(path, expected, private=False):
    require(protected_bytes(path, private=private) == expected, 'UPGRADE_DURABILITY_DRIFT')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        first = os.fstat(fd)
        current = path.lstat()
        require(stat.S_ISREG(first.st_mode) and first.st_uid == 0 and
                first.st_nlink == 1 and not first.st_mode & (0o7077 if private else 0o7022) and
                (first.st_dev, first.st_ino) == (current.st_dev, current.st_ino),
                'UPGRADE_DURABILITY_IDENTITY')
        os.fsync(fd)
    finally:
        os.close(fd)
    require(protected_bytes(path, private=private) == expected, 'UPGRADE_DURABILITY_DRIFT')


@contextlib.contextmanager
def signed_upgrade(ref):
    # Upgrade only from the currently signed immutable V3 source. The
    # historic create-only installation flow remains separately unchanged.
    for path in (*reversed(SIGNED_LOCK.parent.parents), SIGNED_LOCK.parent,
                 *reversed(SIGNED_CURRENT.parent.parents), SIGNED_CURRENT.parent):
        safe_dir(path)
    fd = os.open(SIGNED_LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
                stat.S_IMODE(info.st_mode) == 0o600, 'UPGRADE_V3_LOCK_UNTRUSTED')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        check = SIGNED_LOCK.lstat()
        require((info.st_dev, info.st_ino) == (check.st_dev, check.st_ino), 'UPGRADE_V3_LOCK_DRIFT')
        link = SIGNED_CURRENT.lstat()
        require(stat.S_ISLNK(link.st_mode) and link.st_uid == 0 and
                re.fullmatch(r'releases/0\.3\.2-[a-f0-9]{12}', os.readlink(SIGNED_CURRENT)),
                'UPGRADE_SIGNED_CURRENT_UNTRUSTED')
        source = SIGNED_CURRENT.resolve(strict=True)
        require(source.parent == SIGNED_CURRENT.parent / 'releases' and
                Path(__file__).absolute() == source / SIGNED_SELF,
                'UPGRADE_EXACT_SIGNED_SOURCE_REQUIRED')
        path = source / SIGNED_VERIFIER
        for parent in (*reversed(path.parent.parents), path.parent):
            safe_dir(parent)
        raw = protected_bytes(path)
        blob = hashlib.sha1(b'blob ' + str(len(raw)).encode('ascii') + b'\0' + raw).hexdigest()
        require(blob == SIGNED_VERIFIER_BLOB, 'UPGRADE_SIGNED_VERIFIER_PIN')
        verifier = types.ModuleType('pinned_v3_alignment')
        verifier.__file__ = str(path)
        exec(compile(raw, str(path), 'exec'), verifier.__dict__)
        checked, revision = verifier.attest_signed_source()
        require(checked == source and revision == ref, 'UPGRADE_SIGNED_REVISION_MISMATCH')
        yield
    finally:
        os.close(fd)


def upgrade(code, main, recovery, apply):
    # Existing legacy helper and wrapper remain byte-identical. Only the
    # dispatcher is atomically replaced, after a durable old-byte backup
    # and create-only installation of its new fixed dependency.
    for folder in (Path('/'), Path('/usr'), Path('/usr/local'),
                   Path('/usr/local/libexec'), Path('/usr/local/sbin'), ROOT):
        safe_dir(folder)
    directory = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(digest(code) == CODEBRIDGE_OPERATOR_SHA256 and
                digest(main) == MAIN_SHA256 and digest(recovery) == RECOVERY_SHA256,
                'UPGRADE_NEW_PINS')
        require(protected_bytes(MAIN) == main and
                protected_bytes(WRAPPER) == WRAPPER_TEXT.encode('ascii'),
                'UPGRADE_INCUMBENT_DEPENDENCY_DRIFT')
        previous = protected_bytes(APP)
        previous_digest = digest(previous)
        require(previous_digest in (OLD_OPERATOR_SHA256, CODEBRIDGE_OPERATOR_SHA256),
                'UPGRADE_UNKNOWN_INCUMBENT')
        if os.path.lexists(RECOVERY):
            require(protected_bytes(RECOVERY) == recovery, 'UPGRADE_RECOVERY_CONFLICT')
        if os.path.lexists(BACKUP):
            require(digest(protected_bytes(BACKUP, private=True)) == OLD_OPERATOR_SHA256,
                    'UPGRADE_BACKUP_CONFLICT')
        if previous_digest == CODEBRIDGE_OPERATOR_SHA256:
            require(os.path.lexists(RECOVERY) and os.path.lexists(BACKUP),
                    'UPGRADE_EXISTING_STATE_INCOMPLETE')
            print('FAST_INSTALL=ALREADY_UPGRADED')
            return 0
        if not apply:
            print('FAST_INSTALL=UPGRADE_PLAN_ONLY')
            return 0
        # The incumbent wrapper does not use the newly installed helper.
        # Any interrupted transition retains the original runnable path.
        if not os.path.lexists(BACKUP):
            fd = os.open(BACKUP, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                         os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
            with os.fdopen(fd, 'wb') as stream:
                stream.write(previous)
                stream.flush()
                os.fsync(stream.fileno())
            os.fsync(directory)
        require(protected_bytes(BACKUP, private=True) == previous,
                'UPGRADE_BACKUP_READBACK')
        install_or_identical(RECOVERY, recovery)
        require(protected_bytes(RECOVERY) == recovery, 'UPGRADE_RECOVERY_READBACK')
        sync_verified_file(BACKUP, previous, private=True)
        sync_verified_file(RECOVERY, recovery)
        os.fsync(directory)
        fd, tmp = tempfile.mkstemp(prefix='.dispatcher-v2-', dir=ROOT)
        try:
            with os.fdopen(fd, 'wb') as stream:
                os.fchmod(stream.fileno(), 0o755)
                stream.write(code)
                stream.flush()
                os.fsync(stream.fileno())
            require(protected_bytes(Path(tmp)) == code, 'UPGRADE_TEMP_READBACK')
            require(protected_bytes(APP) == previous and
                    protected_bytes(MAIN) == main and
                    protected_bytes(WRAPPER) == WRAPPER_TEXT.encode('ascii') and
                    protected_bytes(RECOVERY) == recovery and
                    protected_bytes(BACKUP, private=True) == previous,
                    'UPGRADE_PRECOMMIT_DRIFT')
            os.replace(tmp, APP)
            os.fsync(directory)
            require(protected_bytes(APP) == code, 'UPGRADE_DISPATCHER_READBACK')
        finally:
            # Only the private temporary file from this invocation.
            if os.path.lexists(tmp):
                os.unlink(tmp)
        print('FAST_INSTALL=UPGRADE_VERIFIED')
        print('APPROVAL_MUTATION=NONE PRODUCTION_MUTATION=NONE')
        return 0
    finally:
        os.close(directory)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Elite root create-only reviewed fast-release installer')
    parser.add_argument('--reviewed-codebridge-sha', required=True,
                        help='immutable protected CodeBridge merge SHA containing the reviewed helper')
    parser.add_argument('--apply', action='store_true', help='explicit owner-approved installation')
    parser.add_argument('--upgrade', action='store_true', help='guarded exact incumbent migration')
    parser.add_argument(CONFIRM, action='store_true', help='explicit owner consent for root installation')
    args = parser.parse_args(argv)
    root_elite()
    require(bool(SHA.fullmatch(args.reviewed_codebridge_sha)), 'REVIEWED_COMMIT_SHA_REQUIRED')
    require(args.apply == args.confirm_elite_root_reviewed_adapters_install,
            'OWNER_APPLY_CONFIRMATION_REQUIRED')
    ref = args.reviewed_codebridge_sha
    # Network bytes are never executed before SHA-256 and owner pin verification.
    code = pinned_bytes(f'https://raw.githubusercontent.com/{CODEBRIDGE_REPO}/{ref}/{CODEBRIDGE_OPERATOR}',
                        CODEBRIDGE_OPERATOR_SHA256, 120000)
    main = pinned_bytes(f'https://raw.githubusercontent.com/kmjtechno/kmj-main-platform/{MAIN_COMMIT}/{MAIN_FILE}',
                        MAIN_SHA256, 120000)
    recovery = pinned_bytes(f'https://raw.githubusercontent.com/{CODEBRIDGE_REPO}/{ref}/{RECOVERY_FILE}',
                            RECOVERY_SHA256, 120000)
    print('FAST_INSTALL_PINNED_SOURCES=PASS')
    if args.upgrade:
        with signed_upgrade(ref):
            return upgrade(code, main, recovery, args.apply)
    if not args.apply:
        print('FAST_INSTALL=DRY_RUN_UNCHANGED')
        return 0
    for folder in (Path('/usr'), Path('/usr/local'), Path('/usr/local/libexec'),
                   Path('/usr/local/sbin')):
        safe_dir(folder)
    safe_dir(ROOT, create=True)
    for name, target, payload in [('main-platform-adapter', MAIN, main),
                                  ('main-platform-recovery-v2', RECOVERY, recovery),
                                  ('dispatcher', APP, code),
                                  ('one-command-cli', WRAPPER, WRAPPER_TEXT.encode('ascii'))]:
        state = install_or_identical(target, payload)
        print(f'FAST_INSTALL_{name.upper().replace("-", "_")}={state}')
    print('FAST_INSTALL=CREATE_ONLY_PASS')
    print('SIGNING=NOT_STARTED')
    print('PRODUCTION_MUTATION=NONE')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (Blocked, OSError, ValueError, TypeError) as error:
        code = str(error) if isinstance(error, Blocked) else 'LOCAL_INSTALL_EXCEPTION'
        print('FAST_INSTALL=BLOCKED:' + code)
        raise SystemExit(2)
