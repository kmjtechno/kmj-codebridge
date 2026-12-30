#!/usr/bin/env python3
"""KMJ-elite read-only, secret-free full server diagnostic snapshot.

Designed to minimize manual SSH checks and serve as a SHA-pinned diagnostic
helper for KMJ CodeBridge. Accepts no caller-supplied paths, units, or shell
arguments, never reads .env or private keys, and never mutates host state.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess

SYSTEMCTL = '/usr/bin/systemctl'
GETFACL = '/usr/bin/getfacl'
TEST_BIN = '/usr/bin/test'
MAX_FAILED_UNITS = 25
SAFE_UNIT = re.compile(r'^[A-Za-z0-9@._:-]{1,128}$')
SAFE_RELEASE = re.compile(r'^platform-[a-f0-9]{12}$')
PERMS_RE = re.compile(r'^[rwx-]{3}$')
OWNER_RE = re.compile(r'^#\s*owner:\s*(\S+)$')
EFFECTIVE_RE = re.compile(r'effective:([rwx-]{3})')
MAIN_CURRENT = Path('/home/kmjprod/current')
MAIN_SHARED_STORAGE = Path('/home/kmjprod/shared/storage')
FIXED_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}

CORE_UNITS: dict[str, str] = {
    'nginx': 'nginx.service',
    'phpFpm': 'php8.4-fpm.service',
    'postgresql': 'postgresql.service',
    'unbound': 'unbound.service',
    'postfix': 'postfix.service',
    'clamav': 'clamav-daemon.service',
    'mailEngine': 'kmj-mail-engine-production-candidate.service',
    'kristi': 'kmj-kristi-jarvis.service',
    'freeLlmApi': 'kmj-freellmapi.service',
    'codebridgeGatewayStaging': 'kmj-codebridge-gateway-stage.service',
    'codebridgeSupervisor': 'kmj-codebridge-supervisor.service',
    'codebridgeDevSupervisor': 'kmj-codebridge-dev-supervisor.service',
    'codebridgeMainPlatform': 'kmj-codebridge-kmj-main-platform.service',
    'codebridgeDev': 'kmj-codebridge-dev.service',
}


def run_fixed(argv: list[str], timeout: int = 8) -> tuple[int, str]:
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
        return res.returncode, res.stdout or ''
    except (OSError, subprocess.TimeoutExpired):
        return 127, ''


def parse_props(raw: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in raw.splitlines():
        if '=' not in line:
            continue
        key, val = line.split('=', 1)
        key = key.strip()
        if key:
            out[key] = val.strip()
    return out


def read_failed_units(runner=run_fixed) -> dict:
    rc, raw = runner([SYSTEMCTL, 'list-units', '--failed', '--plain', '--no-legend', '--no-pager'])
    if rc != 0:
        return {'inspected': False, 'count': None, 'units': [], 'truncated': False}
    units: list[str] = []
    total = 0
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        unit = stripped.split()[0]
        if not SAFE_UNIT.fullmatch(unit):
            continue
        total += 1
        if len(units) < MAX_FAILED_UNITS:
            units.append(unit)
    return {
        'inspected': True,
        'count': total,
        'units': units,
        'truncated': total > len(units),
    }


def read_core_services(runner=run_fixed) -> dict[str, dict]:
    result: dict[str, dict] = {}
    for key, unit in CORE_UNITS.items():
        rc, raw = runner([
            SYSTEMCTL,
            'show',
            unit,
            '--property=LoadState',
            '--property=ActiveState',
            '--property=SubState',
            '--property=Result',
            '--property=ExecMainStatus',
            '--no-pager',
        ])
        if rc != 0:
            result[key] = {
                'installed': False,
                'activeState': 'unknown',
                'subState': 'unknown',
                'result': 'unknown',
                'execMainStatus': 'unknown',
            }
            continue
        props = parse_props(raw)
        result[key] = {
            'installed': props.get('LoadState') == 'loaded',
            'activeState': props.get('ActiveState', 'unknown'),
            'subState': props.get('SubState', 'unknown'),
            'result': props.get('Result', 'unknown'),
            'execMainStatus': props.get('ExecMainStatus', 'unknown'),
        }
    return result


def parse_getfacl_www_readable(raw: str) -> bool | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    owner: str | None = None
    owner_perms: str | None = None
    www_user_perms: str | None = None
    www_user_eff: str | None = None
    www_group_perms: str | None = None
    www_group_eff: str | None = None
    mask_perms: str | None = None
    other_perms: str | None = None
    saw_entry = False

    for line in raw.splitlines():
        trimmed = line.strip()
        if not trimmed:
            continue
        if trimmed.startswith('#'):
            m_owner = OWNER_RE.match(trimmed)
            if m_owner:
                owner = m_owner.group(1)
            continue
        entry_part, _, comment_part = trimmed.partition('#')
        entry = entry_part.strip()
        eff_match = EFFECTIVE_RE.search(comment_part) if comment_part else None
        effective = eff_match.group(1) if eff_match else None
        parts = entry.split(':')
        if len(parts) != 3:
            continue
        kind, qualifier, perms = parts
        if not PERMS_RE.fullmatch(perms):
            continue
        saw_entry = True

        if kind == 'user' and qualifier == '':
            owner_perms = perms
        elif kind == 'user' and qualifier == 'www-data':
            www_user_perms = perms
            www_user_eff = effective
        elif kind == 'group' and qualifier == 'www-data':
            www_group_perms = perms
            www_group_eff = effective
        elif kind == 'mask' and qualifier == '':
            mask_perms = perms
        elif kind == 'other' and qualifier == '':
            other_perms = perms

    if not saw_entry:
        return None

    mask_allows_read = mask_perms is None or ('r' in mask_perms)
    if owner == 'www-data' and owner_perms is not None:
        return 'r' in owner_perms
    if www_user_perms is not None:
        if www_user_eff is not None:
            return 'r' in www_user_eff
        return ('r' in www_user_perms) and mask_allows_read
    if www_group_perms is not None:
        if www_group_eff is not None:
            return 'r' in www_group_eff
        if ('r' in www_group_perms) and mask_allows_read:
            return True
    if other_perms is not None:
        return 'r' in other_perms
    return False


def probe_www_readable(target: Path, runner=run_fixed) -> bool | None:
    rc, raw = runner([GETFACL, '-p', '--', str(target)])
    if rc != 0:
        return None
    return parse_getfacl_www_readable(raw)


def read_production_continuity(
    *,
    runner=run_fixed,
    current_link: Path = MAIN_CURRENT,
    shared_storage: Path = MAIN_SHARED_STORAGE,
    test_bin: Path = Path(TEST_BIN),
) -> dict:
    blockers: list[str] = []
    current_release: str | None = None
    resolved_current: Path | None = None
    try:
        resolved_current = current_link.resolve(strict=True)
        if SAFE_RELEASE.fullmatch(resolved_current.name):
            current_release = resolved_current.name
        else:
            blockers.append('CURRENT_RELEASE_NAME_UNEXPECTED')
    except OSError:
        blockers.append('CURRENT_RELEASE_POINTER_UNREADABLE')

    storage_linked = False
    env_present = False
    env_mode_safe = False
    public_readable = False
    env_blocked = False

    if resolved_current is not None:
        app_root = resolved_current / 'apps' / 'platform'
        storage_path = app_root / 'storage'
        env_path = app_root / '.env'
        public_index = app_root / 'public' / 'index.php'

        try:
            st = storage_path.lstat()
            if stat.S_ISLNK(st.st_mode) and storage_path.resolve(strict=True) == shared_storage:
                storage_linked = True
        except OSError:
            storage_linked = False
        if not storage_linked:
            blockers.append('CONTINUITY_STORAGE_NOT_SHARED')

        try:
            env_st = env_path.lstat()
            env_present = stat.S_ISREG(env_st.st_mode)
            env_mode_safe = env_present and (env_st.st_mode & 0o077) == 0
        except OSError:
            env_present = False
            env_mode_safe = False
        if not env_present:
            blockers.append('CONTINUITY_ENV_MISSING')
        elif not env_mode_safe:
            blockers.append('CONTINUITY_ENV_UNSAFE_MODE')

        public_probe = probe_www_readable(public_index, runner=runner)
        public_readable = public_probe is True
        if not public_readable:
            blockers.append('CONTINUITY_PUBLIC_INDEX_UNREADABLE')

        env_probe = probe_www_readable(env_path, runner=runner)
        env_blocked = env_probe is False
        if env_probe is True:
            blockers.append('CONTINUITY_ENV_EXPOSED_TO_WWW_DATA')
        elif env_probe is None and env_present:
            blockers.append('CONTINUITY_ENV_ACL_UNVERIFIED')

    try:
        posix_gnu_test = test_bin.resolve(strict=True).name == 'gnutest'
    except OSError:
        posix_gnu_test = False

    return {
        'currentRelease': current_release,
        'storageIsSharedSymlink': storage_linked,
        'envPresent': env_present,
        'envModeSafe': env_mode_safe,
        'publicIndexReadableByWwwData': public_readable,
        'envBlockedForWwwData': env_blocked,
        'posixTestUsesGnu': posix_gnu_test,
        'ready': len(blockers) == 0,
        'blockers': blockers,
    }


def collect_snapshot(
    *,
    runner=run_fixed,
    current_link: Path = MAIN_CURRENT,
    shared_storage: Path = MAIN_SHARED_STORAGE,
    test_bin: Path = Path(TEST_BIN),
) -> dict:
    disk = shutil.disk_usage('/')
    load1, load5, load15 = os.getloadavg() if hasattr(os, 'getloadavg') else (0.0, 0.0, 0.0)
    return {
        'schema': 'KMJ_ELITE_SERVER_DIAGNOSE_V1',
        'mode': 'READ_ONLY',
        'secretFree': True,
        'hostname': socket.gethostname().split('.')[0],
        'disk': {
            'totalBytes': disk.total,
            'freeBytes': disk.free,
            'usedPercent': round((disk.used / disk.total) * 100, 1) if disk.total else 0.0,
        },
        'loadAverage': {
            'one': round(load1, 2),
            'five': round(load5, 2),
            'fifteen': round(load15, 2),
        },
        'failedUnits': read_failed_units(runner),
        'coreServices': read_core_services(runner),
        'productionContinuity': read_production_continuity(
            runner=runner,
            current_link=current_link,
            shared_storage=shared_storage,
            test_bin=test_bin,
        ),
        'productionReleaseApprovedByThisCheck': False,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='KMJ-elite read-only full server diagnostic')
    parser.add_argument('--json', action='store_true', help='emit compact JSON snapshot')
    args = parser.parse_args(argv)
    snap = collect_snapshot()
    if args.json:
        print(json.dumps(snap, sort_keys=True, separators=(',', ':')))
        return 0
    failed = snap['failedUnits']
    cont = snap['productionContinuity']
    print(f"HOST={snap['hostname']}")
    print(f"FAILED_UNITS={failed['count']}")
    print(f"DISK_USED_PCT={snap['disk']['usedPercent']}")
    print(f"MAIN_PLATFORM_LIVE={cont['currentRelease'] or 'UNKNOWN'}")
    print(f"CONTINUITY_READY={'YES' if cont['ready'] else 'NO'}")
    print(f"POSIX_GNU_TEST={'YES' if cont['posixTestUsesGnu'] else 'NO'}")
    if cont['blockers']:
        print('CONTINUITY_BLOCKERS=' + ','.join(cont['blockers']))
    print('ELITE_DIAGNOSE=READ_ONLY_COMPLETE')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
