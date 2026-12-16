#!/usr/bin/env python3
"""KMJ Elite root-only, reviewed-adapter fast release dispatcher.

Release admission is NOT a generic root shell. Only two exact, pinned adapters
are admitted in V2. Every other project fails closed pending a separate
reviewed adapter. No user supplied paths, commands, URLs or repositories.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlparse
from urllib.request import Request, urlopen

ROOT = Path('/usr/local/libexec/kmj-fast-release')
MAIN_HELPER = ROOT / 'owner-release-main-platform.sh'
# Reviewed owner helper at kmj-main-platform 7d8cc8d9e5c5...
MAIN_HELPER_SHA256 = '325b24d32ebcf01b42994276a7beb550ed72c69cb044f8ffab03db6f1e218cec'
# This reviewed operational source is immutable and independent of each release
# candidate. Updating a candidate never requires re-pinning these same bytes.
MAIN_PREPARE_COMMIT = '337914e8a47aa572d982fce2d0df5d8ea2293ef4'
MAIN_PREPARE_SOURCES = {
    'stage-fast-main-candidate-no-activation.sh': 'ebdb77fa56e8e48c32e21d7d1c53a28c56666dd0cc7c002d200706478e1e9a24',
    'prepare-main-platform-local-recovery-exact.sh': '03b5a744005e9c2bbe27052f355a122002bda3ad2d9ba7c67b52a37f1574d006',
    'audit-main-backup-upload-coverage-20261031.py': 'cbe18f3b393ecbe6dfad871db50794efaa2075690032b5a5ae1fa27265463468',
    'prepare-elite-root-staging-candidate-20261119.py': 'a69a370786afa9f94b5b1860d0640c8b1cf12110863512470d4612b1c98eb83f',
    'elite-preapproval-disposable-rehearsal.py': 'c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726',
    'rehearse-app-http-db-rollback-20261029.py': '839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9',
}
MAIN_PREPARE_STATE = Path('/var/lib/kmj-main-platform/release-prepare')
MAIN_STAGE_SITE = Path('/home/kmjstage/htdocs/staging.kmjtechno.com')
MAIN_STAGE_RELEASES = Path('/home/kmjstage/releases')
MAIN_PREPARE_ENV = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
                    'HOME': '/root', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}
SIGNER = Path('/usr/local/libexec/kmj-codebridge-elite-signer/production/elite-onehost-release-v2.mjs')
# Reviewed 2026-11-23 signer CI-gate upgrade; never trust a runtime-supplied hash.
SIGNER_SHA256 = '3f86748f560427f7d6cc70cc049d1180506d79f0349c2d11e45a3e86535bbec3'
RUNUSER = '/usr/sbin/runuser'
SELF = ROOT / 'elite_fast_release_v2.py'
V3_POLICY = Path('/etc/kmj-codebridge-release/artifact-v3-policy.json')
V3_STATE = Path('/var/lib/kmj-codebridge-release/artifact-v3-state.json')
V3_LEDGER = Path('/var/lib/kmj-codebridge-signer/.local/state/kmj-codebridge/auto-sign/release-sequence-ledger-v3.json')
V3_TIMER = 'kmj-codebridge-artifact-release-v3.timer'
V3_PHASES = frozenset({'idle', 'prepared', 'published', 'feed_ready', 'cutover_started', 'live', 'blocked'})
V3_HASH = re.compile(r'^[0-9a-f]{64}$')
SHA = re.compile(r'^[0-9a-f]{40}$')
CONFIRM = 'OWNER_APPROVES_PINNED_FAST_RELEASE'
GITHUB_API = 'https://api.github.com'
ROOT_RELEASES = Path('/home/kmjprod/releases')
CURRENT = Path('/home/kmjprod/current')
NODE_CANDIDATES = ('/opt/kmj-codebridge-node/bin/node', '/usr/local/bin/node', '/usr/bin/node', '/opt/node24/bin/node')

# Every supported project must have reviewed, fixed source and exact adapters.
# A root CLI caller cannot register a new repository or select an executable.
PROJECTS = {
    'main-platform': {
        'repo': 'kmjtechno/kmj-main-platform',
        'required_workflows': ('Verify Foundation', 'Staging Promotion Gate', 'Server Infrastructure CI'),
        'actions': ('status', 'inspect', 'prepare', 'release', 'post-activation', 'reconcile-historical'),
    },
    'codebridge': {
        'repo': 'kmjtechno/kmj-codebridge',
        'required_workflows': ('CodeBridge CI',),
        'actions': ('status', 'inspect', 'preflight', 'sign', 'release'),
    },
}
DISABLED_PROJECTS = {
    'cloudos': 'CLOUDOS_RELEASE_ADAPTER_NOT_REVIEWED',
    'omnidesk': 'WINDOWS_SIGNED_RELEASE_ADAPTER_NOT_REVIEWED',
    'calibration': 'WINDOWS_SIGNED_RELEASE_ADAPTER_NOT_REVIEWED',
    'cinecore': 'WINDOWS_SIGNED_RELEASE_ADAPTER_NOT_REVIEWED',
}


class Blocked(Exception):
    pass


def require(ok: bool, code: str) -> None:
    if not ok:
        raise Blocked(code)


def require_elite_root() -> None:
    require(os.geteuid() == 0, 'ELITE_ROOT_REQUIRED')
    require(socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'WRONG_HOST')


def sha_input(raw: str | None) -> str:
    require(isinstance(raw, str) and bool(SHA.fullmatch(raw)), 'EXACT_MAIN_SHA_REQUIRED')
    return raw


def trusted_regular_file(path: Path, expected_sha: str, max_bytes: int = 200000) -> None:
    # All trusted code must be root-owned and not replaceable by unprivileged users.
    require(path.is_absolute(), 'REVIEWED_PATH_REQUIRED')
    for parent in (Path('/usr'), Path('/usr/local'), Path('/usr/local/libexec'), path.parent.parent, path.parent):
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not (st.st_mode & 0o022), 'TRUSTED_PARENT_INVALID')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1 and
                not (before.st_mode & 0o022) and 0 < before.st_size <= max_bytes,
                'PINNED_FILE_IDENTITY_INVALID')
        data = bytearray()
        while len(data) < before.st_size:
            chunk = os.read(fd, before.st_size - len(data))
            require(bool(chunk), 'PINNED_FILE_SHORT_READ')
            data.extend(chunk)
        after = os.fstat(fd)
        require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) ==
                (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns),
                'PINNED_FILE_CHANGED')
        require(hashlib.sha256(data).hexdigest() == expected_sha, 'PINNED_FILE_SHA_MISMATCH')
    finally:
        os.close(fd)


def github_json(uri_path: str) -> dict:
    require(uri_path.startswith('/repos/kmjtechno/') and not ('..' in uri_path), 'UNTRUSTED_GITHUB_API_PATH')
    req = Request(GITHUB_API + uri_path, headers={
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'KMJ-Elite-Fast-Release-1.0',
    })
    try:
        with urlopen(req, timeout=12) as res:
            require(urlparse(res.geturl()).scheme == 'https' and
                    urlparse(res.geturl()).hostname == 'api.github.com',
                    'GITHUB_API_REDIRECT_REJECTED')
            raw = res.read(1048577)
            require(len(raw) <= 1048576, 'GITHUB_API_OVERSIZED')
            obj = json.loads(raw)
            require(isinstance(obj, dict), 'GITHUB_API_INVALID_JSON')
            return obj
    except Blocked:
        raise
    except (OSError, TimeoutError, ValueError, TypeError):
        raise Blocked('GITHUB_API_UNAVAILABLE') from None


def verify_exact_main_ci(repo: str, sha: str, required: tuple[str, ...]) -> dict[str, str]:
    # Guard a fixed repository, never caller-supplied repository or branch.
    require(repo in tuple(p['repo'] for p in PROJECTS.values()), 'REPOSITORY_NOT_ALLOWLISTED')
    sha_input(sha)
    main = github_json(f'/repos/{repo}/git/ref/heads/main')
    require(main.get('object', {}).get('sha') == sha, 'MAIN_HEAD_CHANGED_OR_SHA_NOT_MAIN')
    runs = github_json(f'/repos/{repo}/actions/runs?branch=main&head_sha={sha}&per_page=100')
    rows = runs.get('workflow_runs')
    require(isinstance(rows, list) and 0 < len(rows) < 100, 'EXACT_HEAD_WORKFLOW_RUNS_UNVERIFIED')
    latest: dict[str, dict] = {}
    for x in rows:
        require(isinstance(x, dict), 'WORKFLOW_RUN_INVALID')
        if x.get('head_sha') != sha or x.get('head_branch') != 'main':
            continue
        name = x.get('name')
        if not isinstance(name, str) or not isinstance(x.get('id'), int):
            raise Blocked('WORKFLOW_RUN_IDENTITY_INVALID')
        if name not in latest or x['id'] > latest[name]['id']:
            latest[name] = x
    require(all(name in latest for name in required), 'REQUIRED_CI_CHECK_ABSENT')
    require(all(x.get('status') == 'completed' and x.get('conclusion') == 'success'
                for x in latest.values()), 'EXACT_HEAD_CI_NOT_ALL_GREEN')
    # Check main HEAD again: avoid admitting a stale SHA after validation.
    final = github_json(f'/repos/{repo}/git/ref/heads/main')
    require(final.get('object', {}).get('sha') == sha, 'MAIN_MOVED_DURING_ADMISSION')
    return {name: 'PASS' for name in required}


def current_main_platform() -> str:
    try:
        candidate = CURRENT.resolve(strict=True)
        root = ROOT_RELEASES.resolve(strict=True)
    except OSError:
        raise Blocked('LIVE_RELEASE_POINTER_UNAVAILABLE') from None
    require(candidate.parent == root and candidate.name.startswith('platform-'),
            'LIVE_RELEASE_POINTER_UNTRUSTED')
    return candidate.name


def trusted_node24_binary(candidate: str) -> Path | None:
    # Never exec Node from a writable ancestor: the process runs under the
    # privileged owner's Ed25519 signer identity after dropping root.
    try:
        resolved = Path(candidate).resolve(strict=True)
        for entry in (resolved, *resolved.parents):
            st = entry.lstat()
            if st.st_uid != 0 or st.st_mode & 0o022:
                return None
            if entry == resolved:
                if not (stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and
                        st.st_mode & 0o111 and not st.st_mode & 0o6000 and
                        10000 < st.st_size < 200000000):
                    return None
            elif not stat.S_ISDIR(st.st_mode):
                return None
        return resolved
    except OSError:
        return None


def verified_node24() -> str:
    for candidate in NODE_CANDIDATES:
        try:
            resolved = trusted_node24_binary(candidate)
            if resolved is None:
                continue
            result = subprocess.run([str(resolved), '--version'], capture_output=True, text=True,
                                    timeout=4, check=False, env={'PATH': '/usr/bin:/bin', 'LANG': 'C'})
            if result.returncode == 0 and re.fullmatch(r'v24\.\d+\.\d+\n?', result.stdout):
                return str(resolved)
        except (OSError, subprocess.TimeoutExpired):
            continue
    raise Blocked('PINNED_ROOT_OWNED_NODE24_NOT_FOUND')


# The pinned V2 operator emits only enumerated, public-safe blocker codes.
# Never surface raw child stdout or stderr.
SAFE_SIGNER_CODES = frozenset({
    'APPROVED_SOURCE_MOVED', 'OWNER_AUTOSIGN_POLICY_NOT_APPROVED',
    'OWNER_POLICY_NOT_APPROVED', 'AUTOSIGN_SINGLE_FLIGHT_OR_STALE_LOCK',
    'PROTECTED_MAIN_REVIEWS_MISSING', 'GITHUB_REPOSITORY_AUTO_MERGE_DISABLED',
    'EXACT_HEAD_CI_NOT_GREEN', 'OWNER_PUBLIC_KEY_NOT_PINNED',
    'SIGNED_HISTORY_SIGNATURE_INVALID', 'SOURCE_HISTORY_NOT_DESCENDANT',
    'SEQUENCE_POLICY_EXHAUSTED', 'RELEASE_BRANCH_ALREADY_EXISTS',
    'AUTOSIGN_PREKEY_RACE', 'OWNER_POLICY_CHANGED_BEFORE_KEY',
    'PINNED_COMMAND_FAILED', 'ELITE_SIGNED_DEPLOY_TIMER_NOT_ACTIVE',
    'SIGNER_KEY_FILE_NOT_PROTECTED', 'OWNER_POLICY_UNTRUSTED',
    'OWNER_SIGNER_RECEIPT_UNVERIFIED', 'OWNER_SIGNING_FAILED_REVIEW_REQUIRED',
    'INSTALLED_SIGNER_PIN_MISMATCH', 'SIGNER_HOME_UNSAFE',
})


def signer_blocker(stdout: str) -> str:
    prefix = 'ELITE_ONEHOST=BLOCKED:'
    matches = [line[len(prefix):] for line in stdout.splitlines() if line.startswith(prefix)]
    if len(matches) == 1 and matches[0] in SAFE_SIGNER_CODES:
        return matches[0]
    return 'PINNED_OPERATOR_REFUSED_OR_FAILED'


def invoke_fixed(argv: list[str], timeout: int, env: dict[str, str], *, owner_operator: bool = False) -> str:
    try:
        result = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                                cwd='/', env=env, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise Blocked('PINNED_EXECUTION_UNAVAILABLE_OR_TIMEOUT') from None
    # No raw stdout/stderr: pinned programs can emit sensitive diagnostics.
    if result.returncode != 0:
        raise Blocked(signer_blocker(result.stdout) if owner_operator
                      else 'PINNED_OPERATOR_REFUSED_OR_FAILED')
    return result.stdout[-16384:]


def main_prepare_source(name: str) -> bytes:
    require(name in MAIN_PREPARE_SOURCES, 'MAIN_PREPARE_SOURCE_NOT_PINNED')
    url = ('https://raw.githubusercontent.com/kmjtechno/kmj-main-platform/'
           + MAIN_PREPARE_COMMIT + '/scripts/operations/' + name)
    try:
        with urlopen(Request(url, headers={'User-Agent': 'KMJ-Universal-Release'}), timeout=25) as res:
            target = urlparse(res.geturl())
            require(target.scheme == 'https' and target.hostname == 'raw.githubusercontent.com',
                    'MAIN_PREPARE_SOURCE_REDIRECT')
            raw = res.read(120001)
    except (OSError, TimeoutError, ValueError):
        raise Blocked('MAIN_PREPARE_SOURCE_UNAVAILABLE') from None
    require(0 < len(raw) <= 120000 and hashlib.sha256(raw).hexdigest() ==
            MAIN_PREPARE_SOURCES[name], 'MAIN_PREPARE_SOURCE_PIN_MISMATCH')
    return raw


def main_prepare_baseline() -> tuple[str, str]:
    live = current_main_platform()
    require(re.fullmatch(r'platform-[a-f0-9]{12}', live) is not None,
            'MAIN_PREPARE_LIVE_IDENTITY')
    require(MAIN_STAGE_SITE.is_symlink(), 'MAIN_PREPARE_STAGE_POINTER')
    stage = MAIN_STAGE_SITE.resolve(strict=True)
    stage_sha = stage.parent.parent.name
    require(SHA.fullmatch(stage_sha) is not None and
            stage == MAIN_STAGE_RELEASES / stage_sha / 'apps/platform',
            'MAIN_PREPARE_STAGE_IDENTITY')
    return live, stage_sha


def main_prepare_refs(sha: str) -> None:
    for ref in ('main', 'staging-approved'):
        result = github_json('/repos/kmjtechno/kmj-main-platform/git/ref/heads/' + ref)
        require(result.get('object', {}).get('sha') == sha,
                'MAIN_PREPARE_EXACT_STAGE_REF_REQUIRED')


def main_prepare_phases(sha, live, stage, work):
    # The child programs have fixed reviewed byte pins. Only candidate and
    # predecessor identities from the trusted host/GitHub reads are passed.
    def py(name, *args):
        return ['/usr/bin/python3', '-I', '-B', str(work / name), *args]

    def sh(name, *args):
        return ['/bin/bash', str(work / name), *args]

    return (
        ('build', sh('stage-fast-main-candidate-no-activation.sh', sha), 2100,
         ('KMJ_CANDIDATE_SHA=' + sha, 'KMJ_PRODUCTION=UNCHANGED'),
         ('KMJ_FAST_STAGE=PASS', 'KMJ_FAST_STAGE=EXISTING_VERIFIED')),
        ('backup', sh('prepare-main-platform-local-recovery-exact.sh', sha, live), 3600,
         ('LOCAL_BACKUP_WITNESS=PASS', 'LOCAL_DISPOSABLE_POSTGRES_RESTORE=PASS',
          'LOCAL_SCHEMA_VERIFICATION=PASS', 'LOCAL_STORAGE_SCRATCH_RESTORE=PASS_PRIVATE_ONLY',
          'LOCAL_CRITICAL_ROWCOUNT_PARITY=PASS_COUNTS_ONLY', 'APPROVAL_UPDATED=NO'), ()),
        ('coverage', py('audit-main-backup-upload-coverage-20261031.py',
                        '--candidate-sha', sha, '--expected-release', live), 900,
         ('BACKUP_UPLOAD_AUDIT=STORAGE_APP_ONLY_PASS', 'STORAGE_APP_CONTENT_PARITY=PASS',
          'PRODUCTION_RELEASE_MODIFIED=NO'), ()),
        ('staging', py('prepare-elite-root-staging-candidate-20261119.py',
                       '--prepare', sha, stage, live, 'OWNER_STAGE_PREPARE'), 3600,
         ('STAGING_CANDIDATE=ROOT_OWNED_SEALED_PASS', 'STAGING_SOURCE_SHA=' + sha,
          'STAGING_POINTER=UNCHANGED', 'PRODUCTION_POINTER=UNCHANGED',
          'STAGING_PROTECTED_APPROVAL=NOT_CREATED', 'STAGE_ROOT_PREPARE=PASS'), ()),
        ('rollback', py('elite-preapproval-disposable-rehearsal.py', '--run-prestage',
                        '--candidate-sha', sha, '--expected-release', live,
                        '--expected-stage', stage), 3900,
         ('PREAPPROVAL_PG18_BACKUP_RESTORE=PASS', 'APP_HTTP_DB_ROLLBACK_REHEARSAL=PASS',
          'PREAPPROVAL_ISOLATED_DB_AND_CODE_ROLLBACK=PASS',
          'PRESTAGE_ROLLBACK_SCOPE=SEALED_CANDIDATE_ONLY', 'PREAPPROVAL_REHEARSAL=PASS',
          'PRODUCTION_APPROVAL=NOT_GRANTED PRODUCTION_POINTER=UNCHANGED'), ()),
    )


def verify_main_prepare_receipt(output, required, alternatives):
    lines = output.splitlines()
    require(all(lines.count(marker) == 1 for marker in required)
            and (not alternatives or sum(lines.count(marker) for marker in alternatives) == 1),
            'MAIN_PREPARE_PHASE_RECEIPT_UNVERIFIED')
    require(not any(line.startswith(('FAST_RELEASE=BLOCKED', 'STAGE_ROOT_PREPARE=BLOCKED',
                                     'PREAPPROVAL_REHEARSAL=BLOCKED', 'FAILURES=')) and
                    line != 'FAILURES=NONE' for line in lines),
            'MAIN_PREPARE_PHASE_RECEIPT_UNVERIFIED')


def execute_main_prepare(sha, baseline, work, record):
    live, stage = baseline
    for phase, argv, timeout, required, alternatives in main_prepare_phases(sha, live, stage, work):
        main_prepare_refs(sha)
        require(main_prepare_baseline() == baseline, 'MAIN_PREPARE_POINTER_DRIFT')
        record(phase + ':STARTED')
        output = invoke_fixed(argv, timeout, MAIN_PREPARE_ENV)
        verify_main_prepare_receipt(output, required, alternatives)
        require(main_prepare_baseline() == baseline, 'MAIN_PREPARE_POINTER_DRIFT')
        record(phase + ':PASS')
        print('MAIN_PREPARE_' + phase.upper() + '=PASS', flush=True)
    main_prepare_refs(sha)
    verify_exact_main_ci(PROJECTS['main-platform']['repo'], sha,
                         PROJECTS['main-platform']['required_workflows'])
    require(main_prepare_baseline() == baseline, 'MAIN_PREPARE_POINTER_DRIFT')
    record('PREPARED_NOT_ADMITTED')


def complete_main_prepare_journal(raw, sha):
    # A terminal marker by itself is not a valid transaction. Bind every
    # ordered phase and predecessor to the filename; corrupt/partial journals
    # fence further work and require reviewed reconciliation.
    try:
        lines = raw.decode('ascii', errors='strict').splitlines()
    except UnicodeError:
        return False
    phases = ('build', 'backup', 'coverage', 'staging', 'rollback')
    expected = [item for phase in phases for item in (phase + ':STARTED', phase + ':PASS')]
    return (raw.endswith(b'\n') and len(lines) == 14
            and lines[0] == 'CANDIDATE=' + sha
            and re.fullmatch(r'LIVE=platform-[a-f0-9]{12}', lines[1]) is not None
            and re.fullmatch(r'STAGE=[a-f0-9]{40}', lines[2]) is not None
            and lines[3:-1] == expected
            and lines[-1] == 'PREPARED_NOT_ADMITTED')


def _historical_read(path, cap, *, policy=False, pin=None):
    # Owner enrollment is fixed-path, root-only, and never generated by a
    # request. Read and hash the same inode which is subsequently compiled.
    for parent in path.parents:
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and
                not st.st_mode & 0o022, 'DISPOSITION_POLICY_PARENT_UNTRUSTED')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, 'rb') as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
                and not st.st_mode & 0o022 and 0 < st.st_size <= cap
                and (not policy or stat.S_IMODE(st.st_mode) in (0o400, 0o600)),
                'DISPOSITION_POLICY_FILE_UNTRUSTED')
        data = stream.read(cap + 1)
        identity = lambda x: (x.st_dev, x.st_ino, x.st_uid, x.st_mode, x.st_nlink,
                              x.st_size, x.st_mtime_ns, x.st_ctime_ns)
        require(len(data) == st.st_size and identity(st) == identity(os.fstat(stream.fileno()))
                == identity(path.lstat()), 'DISPOSITION_POLICY_FILE_DRIFT')
        require(pin is None or hashlib.sha256(data).hexdigest() == pin,
                'DISPOSITION_ENROLLED_SOURCE_PIN_MISMATCH')
        return data


def _historical_policy_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'DISPOSITION_POLICY_DUPLICATE_FIELD')
        result[key] = value
    return result


def _historical_controller():
    import types
    require_elite_root()
    policy_path = ROOT / 'historical-disposition-policy.json'
    try:
        raw = _historical_read(policy_path, 4096, policy=True)
    except FileNotFoundError:
        raise Blocked('DISPOSITION_TRUST_NOT_ENROLLED') from None
    policy = json.loads(raw, object_pairs_hook=_historical_policy_pairs)
    keys = {'schema', 'controllerSha', 'controllerFileSha256', 'authFileSha256',
            'ownerDerHex', 'reviewerDerHex', 'ownerKeySha256', 'reviewerKeySha256'}
    require(type(policy) is dict and set(policy) == keys and
            policy['schema'] == 'kmj.historical-disposition-policy.v1',
            'DISPOSITION_POLICY_SCHEMA')
    for field, width in (('controllerSha', 40), ('controllerFileSha256', 64),
                         ('authFileSha256', 64), ('ownerDerHex', 88),
                         ('reviewerDerHex', 88), ('ownerKeySha256', 64),
                         ('reviewerKeySha256', 64)):
        require(type(policy[field]) is str and
                re.fullmatch('[a-f0-9]{' + str(width) + '}', policy[field]) is not None,
                'DISPOSITION_POLICY_PIN_FORMAT')
    require(policy['ownerKeySha256'] != policy['reviewerKeySha256'],
            'DISPOSITION_REVIEWER_NOT_INDEPENDENT')

    def load(name, field):
        path = ROOT / (name + '.py')
        data = _historical_read(path, 100000, pin=policy[field])
        module = types.ModuleType(name)
        module.__file__ = str(path)
        module._dispatcher = sys.modules[__name__]
        # Dataclass annotation resolution needs its defining module present.
        previous = sys.modules.get(name)
        sys.modules[name] = module
        try:
            exec(compile(data, str(path), 'exec'), module.__dict__)
        finally:
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous
        return module

    auth = load('main_prepare_disposition_auth', 'authFileSha256')
    controller = load('main_prepare_reconciliation_controller', 'controllerFileSha256')
    require(_historical_read(policy_path, 4096, policy=True) == raw,
            'DISPOSITION_POLICY_DRIFT')
    return controller, auth, policy


def _historical_operation(operation, *args):
    controller, auth, policy = _historical_controller()
    try:
        result = getattr(controller, operation)(*args, auth, policy)
        return result
    except auth.Denied as error:
        code = str(error)
        raise Blocked(code if re.fullmatch('[A-Z0-9_]{3,96}', code)
                      else 'DISPOSITION_AUTH_DENIED') from None


def run_historical_reconciliation(sha):
    import fcntl
    require_elite_root()
    candidate = sha_input(sha)
    for parent in (MAIN_PREPARE_STATE, *MAIN_PREPARE_STATE.parents):
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'MAIN_PREPARE_STATE_UNTRUSTED')
    fd = os.open(MAIN_PREPARE_STATE, os.O_RDONLY | os.O_DIRECTORY |
                 os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        require(st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700,
                'MAIN_PREPARE_STATE_NOT_PRIVATE')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        result = _historical_operation('reconcile', fd, candidate)
    finally:
        os.close(fd)
    print(json.dumps(result, sort_keys=True, separators=(',', ':')))
    print('FAST_RELEASE=HISTORICAL_DISPOSITION_ONLY_NOT_ADMITTED')


def run_main_prepare(sha):
    # No CI waiting inside a privileged invocation: unfinished CI/ref moves
    # stop before creating a transaction or touching candidate/backup paths.
    import fcntl
    if sha is None:
        sha = github_json('/repos/kmjtechno/kmj-main-platform/git/ref/heads/main').get('object', {}).get('sha')
    sha = sha_input(sha)
    verify_exact_main_ci(PROJECTS['main-platform']['repo'], sha,
                         PROJECTS['main-platform']['required_workflows'])
    main_prepare_refs(sha)
    baseline = main_prepare_baseline()
    if baseline[0] == 'platform-' + sha[:12]:
        print('FAST_RELEASE=ALREADY_LIVE_UNCHANGED')
        return
    # Use the existing root-private release-prepare state directory. Require
    # owner installation; do not initialize an untrusted/absent broker root.
    for parent in (MAIN_PREPARE_STATE, *MAIN_PREPARE_STATE.parents):
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and
                not info.st_mode & 0o022, 'MAIN_PREPARE_STATE_UNTRUSTED')
    require(not MAIN_PREPARE_STATE.lstat().st_mode & 0o077, 'MAIN_PREPARE_STATE_NOT_PRIVATE')
    lock = os.open(MAIN_PREPARE_STATE, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked('MAIN_PREPARE_BUSY') from None
        # Fence uncertain work across different revisions too. Only an exact
        # terminal successful journal permits another candidate; never delete
        # an interrupted transaction, automatically retry it or infer success.
        for entry in sorted(MAIN_PREPARE_STATE.glob('universal-prepare-*.journal')):
            require(re.fullmatch(r'universal-prepare-[a-f0-9]{40}\.journal', entry.name) is not None,
                    'MAIN_PREPARE_JOURNAL_UNTRUSTED')
            fd = os.open(entry, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
            with os.fdopen(fd, 'rb') as stream:
                st = os.fstat(stream.fileno())
                require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
                        and stat.S_IMODE(st.st_mode) == 0o600 and 0 < st.st_size <= 4096,
                        'MAIN_PREPARE_JOURNAL_UNTRUSTED')
                raw = stream.read(4097)
            if not complete_main_prepare_journal(raw, entry.name[18:-8]):
                # Default-off: any missing, partial, wrong-candidate or
                # untrusted disposition blocks. Never relabel the old journal.
                digest = _historical_operation('consume', lock, entry.name, raw, sha, baseline)
                print('MAIN_PREPARE_HISTORICAL_DISPOSITION_SHA256=' + digest, flush=True)
            require(entry.name != 'universal-prepare-' + sha + '.journal',
                    'MAIN_PREPARE_ALREADY_RECORDED_RECHECK')
        with tempfile.TemporaryDirectory(prefix='kmj-universal-prepare-', dir='/root') as directory:
            work = Path(directory)
            for name in MAIN_PREPARE_SOURCES:
                raw = main_prepare_source(name)
                with (work / name).open('xb') as stream:
                    stream.write(raw)
            main_prepare_refs(sha)
            require(main_prepare_baseline() == baseline, 'MAIN_PREPARE_POINTER_DRIFT')
            journal = MAIN_PREPARE_STATE / ('universal-prepare-' + sha + '.journal')
            fd = os.open(journal, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                         os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
            with os.fdopen(fd, 'w', encoding='ascii') as stream:
                def record(line):
                    stream.write(line + '\n')
                    stream.flush()
                    os.fsync(stream.fileno())
                record('CANDIDATE=' + sha)
                record('LIVE=' + baseline[0])
                record('STAGE=' + baseline[1])
                os.fsync(lock)
                execute_main_prepare(sha, baseline, work, record)
    finally:
        os.close(lock)
    # Local proof is not an admission or activation. The protected staging
    # and production authorities still have to evaluate all remaining gates.
    print('MAIN_PREPARE_SHA=' + sha)
    print('FAST_RELEASE=PREPARED_NOT_ADMITTED')
    print('PRODUCTION_APPROVAL=NOT_GRANTED PRODUCTION_ACTIVATION=NOT_ATTEMPTED')


def run_main_platform(action: str, sha: str | None) -> None:
    if action == 'reconcile-historical':
        run_historical_reconciliation(sha)
        return
    if action == 'prepare':
        run_main_prepare(sha)
        return
    # The legacy helper used to assert backup/rollback while preparing the
    # release. Do not invoke it as an admission or activation substitute.
    if action == 'release':
        raise Blocked('MAIN_PLATFORM_PROTECTED_ADMISSION_REQUIRED')
    require(action == 'post-activation', 'ACTION_NOT_APPROVED_FOR_PROJECT')
    sha = sha_input(sha)
    require(current_main_platform() == 'platform-' + sha[:12],
            'POST_ACTIVATION_SHA_NOT_LIVE')
    trusted_regular_file(MAIN_HELPER, MAIN_HELPER_SHA256)
    receipt = invoke_fixed(['/bin/bash', str(MAIN_HELPER), '--post-activation', sha], 4500,
                           MAIN_PREPARE_ENV)
    require('CHAIN_EXIT=0' in receipt and 'BLOCKED' not in receipt,
            'OWNER_RELEASE_RECEIPT_UNVERIFIED')
    print('FAST_RELEASE=OWNER_STEP_COMPLETE_ACTIVATION_AND_LIVE_READBACK_REQUIRED')


def v3_authority_present() -> bool:
    """Presence, including an invalid or dangling marker, denies legacy signing."""
    for marker in (V3_POLICY, V3_STATE, V3_LEDGER):
        try:
            marker.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            raise Blocked('V3_AUTHORITY_UNCERTAIN') from None
        return True
    return False


def parse_v3_record(raw: bytes) -> dict:
    """Validate only the bounded recorded-state contract, not a live receipt."""
    try:
        def unique_pairs(pairs):
            result = {}
            for key, value in pairs:
                require(key not in result, 'V3_RECORDED_STATE_INVALID')
                result[key] = value
            return result

        obj = json.loads(raw, object_pairs_hook=unique_pairs)
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Blocked('V3_RECORDED_STATE_INVALID') from None
    require(type(obj) is dict and set(obj) == {
        'schemaVersion', 'phase', 'release', 'lastCutoverAt',
        'errorCode', 'policySha256', 'cutoverFence'
    }, 'V3_RECORDED_STATE_INVALID')
    phase = obj['phase']
    error = obj['errorCode']
    require(type(obj['schemaVersion']) is int and obj['schemaVersion'] == 1
            and type(phase) is str and phase in V3_PHASES
            and type(obj['lastCutoverAt']) is int and obj['lastCutoverAt'] >= 0
            and (error is None or (type(error) is str
                 and re.fullmatch(r'[A-Z][A-Z0-9_]{0,79}', error) is not None))
            and ((phase == 'blocked') == (error is not None)),
            'V3_RECORDED_STATE_INVALID')
    release = obj['release']
    if phase == 'idle':
        require(release is None and obj['policySha256'] is None
                and obj['cutoverFence'] is None, 'V3_RECORDED_STATE_INVALID')
    else:
        require(type(release) is dict and set(release) == {
            'sequence', 'revision', 'manifestSha256', 'archiveSha256'
        } and type(release['sequence']) is int and 1 <= release['sequence'] <= 99999
                and type(release['revision']) is str and SHA.fullmatch(release['revision'])
                and all(type(release[k]) is str and V3_HASH.fullmatch(release[k])
                        for k in ('manifestSha256', 'archiveSha256'))
                and type(obj['policySha256']) is str and V3_HASH.fullmatch(obj['policySha256']),
                'V3_RECORDED_STATE_INVALID')
    fence = obj['cutoverFence']
    require((phase != 'cutover_started' or fence is not None)
            and (fence is None or (phase in ('cutover_started', 'blocked') and type(fence) is dict)),
            'V3_RECORDED_STATE_INVALID')
    return {'phase': phase, 'release': release, 'errorCode': error}


def read_v3_record() -> dict | None:
    # Read the recorded state, not the controller or any signing key.
    try:
        for parent in V3_STATE.parents:
            st = parent.lstat()
            require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0
                    and not st.st_mode & 0o022, 'V3_RECORDED_STATE_UNTRUSTED')
        fd = os.open(V3_STATE, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    except OSError:
        raise Blocked('V3_RECORDED_STATE_UNTRUSTED') from None
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0
                and before.st_nlink == 1 and not before.st_mode & 0o077
                and 0 < before.st_size <= 65536, 'V3_RECORDED_STATE_UNTRUSTED')
        data = bytearray()
        while len(data) < before.st_size:
            chunk = os.read(fd, before.st_size - len(data))
            require(bool(chunk), 'V3_RECORDED_STATE_CHANGED')
            data.extend(chunk)
        after = os.fstat(fd)
        require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
                'V3_RECORDED_STATE_CHANGED')
        return parse_v3_record(bytes(data))
    finally:
        os.close(fd)


def v3_timer_status() -> str:
    try:
        result = subprocess.run(['/usr/bin/systemctl', 'is-active', V3_TIMER],
                                capture_output=True, text=True, timeout=5, cwd='/',
                                env={'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return 'UNKNOWN'
    if result.returncode == 0 and result.stdout.strip() == 'active':
        return 'ACTIVE'
    return 'INACTIVE_OR_UNKNOWN'


def report_v3_record(head: str | None = None) -> tuple[dict | None, str]:
    print('CODEBRIDGE_RELEASE_AUTHORITY=ARTIFACT_V3_ENROLLED_OR_UNCERTAIN')
    timer = v3_timer_status()
    print('CODEBRIDGE_V3_TIMER=' + timer)
    record = read_v3_record()
    print('CODEBRIDGE_V3_RECORDED_PHASE=' + (record['phase'] if record else 'UNKNOWN'))
    if record and record['release'] is not None:
        release = record['release']
        print('CODEBRIDGE_V3_RECORDED_SEQUENCE=' + str(release['sequence']))
        print('CODEBRIDGE_V3_RECORDED_REVISION=' + release['revision'])
        if head is not None:
            print('CODEBRIDGE_V3_RECORDED_MATCHES_MAIN=' +
                  ('YES' if record['phase'] == 'live' and release['revision'] == head else 'NO'))
    if record and record['errorCode'] is not None:
        print('CODEBRIDGE_V3_RECORDED_ERROR=' + record['errorCode'])
    print('CODEBRIDGE_V3_LIVE_ATTESTATION=NOT_PERFORMED')
    return record, timer


def run_codebridge_v3(action: str, sha: str | None) -> None:
    # V3 is independently scheduled. V2 cannot pass a pinned revision into
    # the V3 unit, so never trigger it or invoke the legacy signer here.
    if action == 'inspect':
        report_v3_record()
        print('FAST_RELEASE=V3_INSPECT_READ_ONLY_NOT_LIVE_ATTESTED')
        return
    require(action == 'release', 'V3_LEGACY_ACTION_DISABLED')
    head = sha_input(github_json('/repos/kmjtechno/kmj-codebridge/git/ref/heads/main').get('object', {}).get('sha'))
    if sha is not None:
        require(sha_input(sha) == head, 'MAIN_HEAD_CHANGED_OR_SHA_NOT_MAIN')
    record, timer = report_v3_record(head)
    if record and record['phase'] == 'live' and record['release']['revision'] == head:
        print('FAST_RELEASE=V3_RECORDED_CURRENT_NOT_LIVE_ATTESTED')
        return
    require(timer == 'ACTIVE', 'V3_AUTOMATIC_CONTROLLER_NOT_ACTIVE')
    raise Blocked('V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE')


def run_codebridge(action: str, sha: str | None) -> None:
    if v3_authority_present():
        run_codebridge_v3(action, sha)
        return
    trusted_regular_file(SIGNER, SIGNER_SHA256)
    node = verified_node24()
    env = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
    args = [RUNUSER, '-u', 'kmjsigner', '--', node, str(SIGNER)]
    # Inspect first: it must say ready, never infer readiness from timer alone.
    inspect = invoke_fixed(args + ['--inspect'], 25, env, owner_operator=True)
    require('ELITE_ONEHOST_SIGNER=READY_FOR_OWNER_SIGN' in inspect and
            'SIGNED_DEPLOY_TIMER=ACTIVE' in inspect,
            'OWNER_SIGNER_NOT_ATTESTED')
    if action == 'inspect':
        print('FAST_RELEASE=CODEBRIDGE_SIGNER_READY_NOT_SIGNED')
        return
    require(action in ('preflight', 'sign', 'release'), 'ACTION_NOT_APPROVED_FOR_PROJECT')
    repo = PROJECTS['codebridge']['repo']
    if sha is None:
        require(action in ('preflight', 'release'), 'EXACT_MAIN_SHA_REQUIRED')
        sha = sha_input(github_json(f'/repos/{repo}/git/ref/heads/main').get('object', {}).get('sha'))
    sha = sha_input(sha)
    verify_exact_main_ci(repo, sha, PROJECTS['codebridge']['required_workflows'])
    mode = '--preflight' if action == 'preflight' else '--sign-once'
    result = invoke_fixed(args + [mode, sha], 650, env, owner_operator=True)
    lines = result.splitlines()
    if 'ELITE_OWNER_SIGN=ALREADY_CURRENT' in lines:
        print('FAST_RELEASE=ALREADY_SIGNED_SOURCE_UNCHANGED_NOT_LIVE_ATTESTED')
        return
    require(lines.count('AUTO_SIGNED_SHA=' + sha) == 1 and
            sum(x.startswith('AUTO_SIGNED_SHA=') for x in lines) == 1,
            'OWNER_SIGNED_PR_RECEIPT_UNVERIFIED')
    sequences = [x for x in lines if re.fullmatch(r'AUTO_SIGNED_SEQUENCE=[0-9]{2,6}', x)]
    require(len(sequences) == 1, 'OWNER_SIGNED_PR_RECEIPT_UNVERIFIED')
    if action == 'preflight':
        require('ELITE_OWNER_PREFLIGHT=READY' in lines, 'OWNER_SIGNER_NOT_ATTESTED')
        print('RELEASE_SOURCE_SHA=' + sha)
        print(sequences[0])
        print('FAST_RELEASE=PREFLIGHT_READY_NOT_SIGNED')
        return
    prs = [x for x in lines if re.fullmatch(r'AUTO_SIGNED_PR=https://github\.com/kmjtechno/kmj-codebridge/pull/[0-9]+', x)]
    require('ELITE_OWNER_SIGN=REVIEW_GATED' in lines and len(prs) == 1,
            'OWNER_SIGNED_PR_RECEIPT_UNVERIFIED')
    print('RELEASE_SOURCE_SHA=' + sha)
    print(sequences[0])
    print(prs[0])
    print('FAST_RELEASE=SIGNED_PR_REVIEW_REQUIRED_NOT_LIVE')


CB_UPDATER_UNIT = 'kmj-codebridge-stable-update.service'
CB_UPDATER_LINE = re.compile(r'version ([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}), sequence ([0-9]{1,6}), updated=(true|false)')


def ci_summary(repo: str, sha: str, required: tuple[str, ...]) -> dict[str, str]:
    """Read-only CI verdict per required workflow for one exact SHA (never raises on red)."""
    runs = github_json(f'/repos/{repo}/actions/runs?branch=main&head_sha={sha}&per_page=100')
    rows = runs.get('workflow_runs')
    require(isinstance(rows, list) and len(rows) < 100, 'EXACT_HEAD_WORKFLOW_RUNS_UNVERIFIED')
    latest: dict[str, dict] = {}
    for x in rows:
        if (not isinstance(x, dict) or x.get('head_sha') != sha or x.get('head_branch') != 'main'
                or not isinstance(x.get('name'), str) or not isinstance(x.get('id'), int)):
            continue
        if x['name'] not in latest or x['id'] > latest[x['name']]['id']:
            latest[x['name']] = x
    out: dict[str, str] = {}
    for name in required:
        run = latest.get(name)
        if run is None:
            out[name] = 'ABSENT'
        elif run.get('status') != 'completed':
            out[name] = 'PENDING'
        else:
            out[name] = 'PASS' if run.get('conclusion') == 'success' else 'FAIL'
    return out


def codebridge_live_from_updater() -> tuple[str, str] | None:
    """Last 'version X, sequence N' line the signed stable updater printed (read-only journal)."""
    try:
        result = subprocess.run(['/usr/bin/journalctl', '-u', CB_UPDATER_UNIT, '-n', '60', '--no-pager', '-o', 'cat'],
                                capture_output=True, text=True, timeout=20, cwd='/',
                                env={'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    found = CB_UPDATER_LINE.findall(result.stdout or '')
    return (found[-1][0], found[-1][1]) if found else None


def run_status(project: str) -> None:
    """Read-only release status: main HEAD, exact-head CI, what is live. Never mutates anything."""
    spec = PROJECTS[project]
    repo = spec['repo']
    head = github_json(f'/repos/{repo}/git/ref/heads/main').get('object', {}).get('sha')
    require(isinstance(head, str) and bool(SHA.fullmatch(head)), 'MAIN_HEAD_UNVERIFIED')
    tag = project.upper().replace('-', '_')
    print(f'{tag}_MAIN_HEAD={head}')
    ci = ci_summary(repo, head, spec['required_workflows'])
    for name, verdict in ci.items():
        print('CI_' + re.sub(r'[^A-Z0-9]+', '_', name.upper()).strip('_') + '=' + verdict)
    print('CI_ALL=' + ('GREEN' if all(v == 'PASS' for v in ci.values()) else 'NOT_GREEN'))
    if project == 'main-platform':
        live = current_main_platform()
        print('MAIN_PLATFORM_LIVE=' + live)
        print('LIVE_MATCHES_MAIN_HEAD=' + ('YES' if live == 'platform-' + head[:12] else 'NO'))
    elif v3_authority_present():
        report_v3_record(head)
    else:
        live_cb = codebridge_live_from_updater()
        if live_cb is None:
            print('CODEBRIDGE_LIVE=UNKNOWN_NO_UPDATER_LINE')
        else:
            print('CODEBRIDGE_LIVE_VERSION=' + live_cb[0])
            print('CODEBRIDGE_LIVE_SEQUENCE=' + live_cb[1])
        print('CODEBRIDGE_SIGNING=ELITE_OWNER_POLICY_REVIEW_GATED')
    print('FAST_RELEASE=STATUS_READ_ONLY')


def require_installed_self() -> None:
    require(Path(__file__).resolve() == SELF and SELF.is_file(), 'REVIEWED_ROOT_INSTALL_REQUIRED')
    selfstat = SELF.lstat()
    require(stat.S_ISREG(selfstat.st_mode) and selfstat.st_uid == 0 and
            selfstat.st_nlink == 1 and not selfstat.st_mode & 0o022,
            'REVIEWED_ROOT_INSTALL_UNTRUSTED')
    for parent in SELF.parents:
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'REVIEWED_ROOT_PARENT_UNTRUSTED')


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='KMJ Elite protected, project-adapter fast release')
    parser.add_argument('--project', help='fixed project ID (catalog to list)')
    parser.add_argument('--action', choices=('catalog', 'status', 'inspect', 'preflight', 'prepare', 'release', 'post-activation', 'sign', 'reconcile-historical'),
                        default='catalog')
    parser.add_argument('--sha', help='exact 40-character GitHub main commit SHA')
    parser.add_argument('--confirm', help='explicit owner confirmation for mutations')
    args = parser.parse_args(argv)
    require_elite_root()
    require_installed_self()
    if args.action == 'catalog':
        require(args.project is None and args.sha is None and args.confirm is None,
                'CATALOG_ARGUMENTS_NOT_ALLOWED')
        for name, spec in PROJECTS.items():
            print(f'{name}=REVIEWED_ADAPTER actions={",".join(spec["actions"])}')
        for name, reason in DISABLED_PROJECTS.items():
            print(f'{name}=BLOCKED:{reason}')
        print('FAST_RELEASE=CATALOG_READ_ONLY')
        return 0
    require(args.project in PROJECTS, 'PROJECT_ADAPTER_NOT_APPROVED')
    require(args.action in PROJECTS[args.project]['actions'], 'ACTION_NOT_APPROVED_FOR_PROJECT')
    require((args.action in ('prepare', 'release', 'post-activation', 'sign', 'reconcile-historical')) == (args.confirm == CONFIRM),
            'EXPLICIT_OWNER_APPROVAL_REQUIRED_OR_UNEXPECTED')
    if args.action == 'status':
        require(args.sha is None, 'STATUS_SHA_NOT_ALLOWED')
        run_status(args.project)
        return 0
    if args.action == 'inspect':
        require(args.sha is None, 'INSPECT_SHA_NOT_ALLOWED')
        if args.project == 'main-platform':
            live, stage = main_prepare_baseline()
            print('MAIN_PLATFORM_LIVE=' + live)
            print('MAIN_PLATFORM_STAGE=' + stage)
            print('FAST_RELEASE=MAIN_PLATFORM_PREPARE_INSPECT_NOT_ADMITTED')
        else:
            run_codebridge('inspect', None)
        return 0
    if args.project == 'main-platform':
        run_main_platform(args.action, args.sha)
    else:
        run_codebridge(args.action, args.sha)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (Blocked, OSError, ValueError, TypeError, KeyError, json.JSONDecodeError) as error:
        code = str(error) if isinstance(error, Blocked) else 'LOCAL_GUARD_EXCEPTION'
        print('FAST_RELEASE=BLOCKED:' + code)
        raise SystemExit(2)
