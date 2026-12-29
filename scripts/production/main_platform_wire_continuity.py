#!/usr/bin/env python3
"""KMJ-elite root-only, guarded Main Platform candidate continuity wirer.

Replaces repetitive manual SSH steps for linking shared storage, copying the
private 0600 .env from the active release, and setting least-privilege www-data
POSIX ACLs on a staged candidate release. Never switches /home/kmjprod/current,
never writes approval manifests, never starts services, and never prints secrets.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import time

SHA_RE = re.compile(r'^[a-f0-9]{40}$')
CONFIRM = 'OWNER_WIRES_CANDIDATE_CONTINUITY'
RELEASES_ROOT = Path('/home/kmjprod/releases')
CURRENT_LINK = Path('/home/kmjprod/current')
SHARED_STORAGE = Path('/home/kmjprod/shared/storage')
BACKUP_ROOT = Path('/root/kmj-continuity-backups')
SETFACL = '/usr/bin/setfacl'
RUNUSER = '/usr/sbin/runuser'
TEST_BIN = '/usr/bin/test'
FIXED_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}


class Blocked(Exception):
    pass


def require(ok: bool, code: str) -> None:
    if not ok:
        raise Blocked(code)


def require_elite_root() -> None:
    require(os.geteuid() == 0, 'ELITE_ROOT_REQUIRED')
    require(socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'WRONG_HOST')


def run_fixed(argv: list[str], timeout: int = 15) -> int:
    try:
        res = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd='/',
            env=FIXED_ENV,
            check=False,
        )
        return res.returncode
    except (OSError, subprocess.TimeoutExpired):
        return 127


def resolve_candidate_and_live(
    sha: str,
    *,
    releases_root: Path = RELEASES_ROOT,
    current_link: Path = CURRENT_LINK,
) -> tuple[Path, Path]:
    require(isinstance(sha, str) and bool(SHA_RE.fullmatch(sha)), 'EXACT_SHA_REQUIRED')
    live = current_link.resolve(strict=True)
    require(live.parent == releases_root.resolve(strict=True), 'LIVE_POINTER_UNTRUSTED')
    candidate = (releases_root / f'platform-{sha[:12]}').resolve(strict=True)
    require(candidate.parent == releases_root.resolve(strict=True), 'CANDIDATE_PATH_UNTRUSTED')
    require(candidate != live, 'CANDIDATE_IS_ALREADY_LIVE')
    require((candidate / 'apps' / 'platform' / 'public' / 'index.php').is_file(),
            'CANDIDATE_PUBLIC_INDEX_MISSING')
    return candidate, live


def wire_candidate_continuity(
    sha: str,
    *,
    apply: bool = False,
    releases_root: Path = RELEASES_ROOT,
    current_link: Path = CURRENT_LINK,
    shared_storage: Path = SHARED_STORAGE,
    backup_root: Path = BACKUP_ROOT,
    runner=run_fixed,
    apply_acls: bool = True,
) -> dict:
    candidate, live = resolve_candidate_and_live(
        sha, releases_root=releases_root, current_link=current_link
    )
    require(shared_storage.is_dir() and not shared_storage.is_symlink(),
            'SHARED_STORAGE_MISSING')
    app = candidate / 'apps' / 'platform'
    storage_path = app / 'storage'
    env_path = app / '.env'
    live_env = live / 'apps' / 'platform' / '.env'
    public_dir = app / 'public'
    public_index = public_dir / 'index.php'

    actions: list[str] = []
    if not (storage_path.is_symlink() and storage_path.resolve(strict=True) == shared_storage.resolve(strict=True)):
        actions.append('LINK_SHARED_STORAGE')
    if not env_path.is_file():
        require(live_env.is_file(), 'LIVE_ENV_MISSING')
        actions.append('COPY_PRIVATE_ENV')
    if apply_acls:
        actions.append('APPLY_LEAST_PRIVILEGE_WWW_ACLS')

    if not apply:
        return {
            'status': 'DRY_RUN_UNCHANGED',
            'candidate': candidate.name,
            'live': live.name,
            'plannedActions': actions,
            'productionMutated': False,
        }

    # 1. Wire shared storage symlink (backup any non-symlink dir, never rm -rf)
    if 'LINK_SHARED_STORAGE' in actions:
        if storage_path.exists() or storage_path.is_symlink():
            backup_root.mkdir(mode=0o700, parents=True, exist_ok=True)
            os.chmod(backup_root, 0o700)
            stamp = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())
            dest = backup_root / f'{candidate.name}-git-storage-{stamp}'
            shutil.move(str(storage_path), str(dest))
        storage_path.symlink_to(shared_storage)
        live_stat = live.lstat()
        try:
            os.lchown(storage_path, live_stat.st_uid, live_stat.st_gid)
        except PermissionError:
            pass

    # 2. Copy private .env (0600, matching live release owner, never printed)
    if 'COPY_PRIVATE_ENV' in actions:
        live_env_stat = live_env.lstat()
        data = live_env.read_bytes()
        fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.fchmod(fd, 0o600)
            os.write(fd, data)
            os.fsync(fd)
        finally:
            os.close(fd)
        try:
            os.chown(env_path, live_env_stat.st_uid, live_env_stat.st_gid)
        except PermissionError:
            pass

    # Ensure .env stays strictly 0600 even if it already existed
    os.chmod(env_path, 0o600)

    # 3. Apply least-privilege permissions & POSIX ACLs for www-data
    os.chmod(candidate, 0o750)
    os.chmod(candidate / 'apps', 0o710)
    os.chmod(app, 0o710)
    os.chmod(public_dir, 0o750)

    if apply_acls:
        require(runner([SETFACL, '-m', 'u:www-data:--x', str(candidate), str(candidate / 'apps'), str(app)]) == 0,
                'SETFACL_TRAVERSE_FAILED')
        require(runner([SETFACL, '-m', 'u:www-data:r-x', str(public_dir)]) == 0,
                'SETFACL_PUBLIC_FAILED')
        for sub in ('assets', 'build'):
            sub_path = public_dir / sub
            if sub_path.is_dir():
                require(runner([SETFACL, '-R', '-m', 'u:www-data:rX', str(sub_path)]) == 0,
                        'SETFACL_STATIC_FAILED')
        require(runner([SETFACL, '-m', 'u:www-data:r--', str(public_index)]) == 0,
                'SETFACL_INDEX_FAILED')
        # Verify least-privilege contract before reporting PASS
        require(runner([RUNUSER, '-u', 'www-data', '--', TEST_BIN, '-r', str(public_index)]) == 0,
                'WWW_INDEX_VERIFY_FAILED')
        require(runner([RUNUSER, '-u', 'www-data', '--', TEST_BIN, '-r', str(env_path)]) != 0,
                'WWW_ENV_EXPOSED_BLOCKED')

    return {
        'status': 'CONTINUITY_WIRED_NOT_ACTIVATED',
        'candidate': candidate.name,
        'live': live.name,
        'appliedActions': actions,
        'productionMutated': False,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='KMJ-elite Main Platform candidate continuity wirer')
    parser.add_argument('--sha', required=True, help='exact 40-hex candidate commit SHA')
    parser.add_argument('--apply', action='store_true', help='apply wiring (dry-run if omitted)')
    parser.add_argument('--confirm', help='required owner confirmation when --apply is set')
    args = parser.parse_args(argv)
    require_elite_root()
    if args.apply:
        require(args.confirm == CONFIRM, 'EXPLICIT_OWNER_CONFIRMATION_REQUIRED')
    else:
        require(args.confirm is None, 'CONFIRM_NOT_ALLOWED_ON_DRY_RUN')
    result = wire_candidate_continuity(args.sha, apply=args.apply)
    print(f"CANDIDATE={result['candidate']}")
    print(f"LIVE={result['live']}")
    print(f"CONTINUITY_WIRE={result['status']}")
    print('PRODUCTION_MUTATION=NONE')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (Blocked, OSError, ValueError) as err:
        code = str(err) if isinstance(err, Blocked) else 'LOCAL_GUARD_EXCEPTION'
        print('CONTINUITY_WIRE=BLOCKED:' + code)
        raise SystemExit(2)
