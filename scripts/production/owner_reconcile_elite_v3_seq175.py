#!/usr/bin/env python3
"""Exact seq174 -> owner-signed seq175 reconciliation planner for KMJ-elite.

Default mode is read-only. Exact owner-confirmed apply takes both existing
release fences, verifies V5 signed and live identities, preserves the complete
prior ledger and state, restores the narrow legacy compatibility binding and
pauses only the V3 release timer. Does not sign, publish or restart the gateway.
"""
import re

OLD_REVISION = 'd698f7b5e408e732e79fd02fc445c3a5fd00ddfe'
TARGET = {
    'sequence': 175,
    'revision': '345f69c84a65b83c82fe3bb51c10aff776d61066',
    'manifestSha256': 'e2a3399e10d32afd49ef5fb98d301538b9f7045abdac26feea8ba7da22f5bc28',
    'archiveSha256': '768e58fdc18c168c0ed9af43813aa52fbd844c6a8993e2684553ff5e94a10b84',
}
HASH = re.compile(r'[0-9a-f]{64}')
SHA = re.compile(r'[0-9a-f]{40}')
ID = set(TARGET)
STATE = {'schemaVersion', 'phase', 'release', 'lastCutoverAt', 'errorCode', 'policySha256', 'cutoverFence'}
LEDGER = {'schemaVersion', 'channel', 'baseline', 'entries'}

class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def exact(value, fields):
    return type(value) is dict and set(value) == fields


def identity(value):
    need(exact(value, ID) and type(value['sequence']) is int
         and 1 <= value['sequence'] <= 99999
         and type(value['revision']) is str and SHA.fullmatch(value['revision'])
         and all(type(value[k]) is str and HASH.fullmatch(value[k])
                 for k in ('manifestSha256', 'archiveSha256')), 'V3_RECONCILE_IDENTITY_INVALID')
    return dict(value)


def plan(state, ledger, target, policy_sha, now):
    """Pure proposal; signature and host evidence must be supplied by trusted adapter."""
    target = identity(target)
    need(target == TARGET, 'V3_RECONCILE_TARGET_MISMATCH')
    need(type(policy_sha) is str and HASH.fullmatch(policy_sha)
         and type(now) is int and now > 0, 'V3_RECONCILE_POLICY_OR_CLOCK_INVALID')
    need(exact(state, STATE) and type(state['schemaVersion']) is int
         and state['schemaVersion'] == 1 and state['phase'] == 'live'
         and state['errorCode'] is None and state['cutoverFence'] is None
         and state['policySha256'] == policy_sha
         and type(state['lastCutoverAt']) is int
         and 0 <= state['lastCutoverAt'] <= now, 'V3_RECONCILE_STATE_NOT_QUIESCENT')
    live = identity(state['release'])
    need(live == TARGET or (live['sequence'] == 174 and live['revision'] == OLD_REVISION),
         'V3_RECONCILE_PREDECESSOR_MISMATCH')
    need(exact(ledger, LEDGER) and type(ledger['schemaVersion']) is int
         and ledger['schemaVersion'] == 1 and ledger['channel'] == 'v3'
         and type(ledger['entries']) is list and len(ledger['entries']) <= 175,
         'V3_RECONCILE_LEDGER_INVALID')
    previous = identity(ledger['baseline'])
    seen = {previous['revision']}
    for entry in ledger['entries']:
        need(exact(entry, ID | {'state'}) and entry['state'] == 'published',
             'V3_RECONCILE_PENDING_TRANSACTION')
        current = identity({k: entry[k] for k in ID})
        need(current['sequence'] == previous['sequence'] + 1
             and current['revision'] not in seen, 'V3_RECONCILE_LEDGER_HISTORY_INVALID')
        previous = current
        seen.add(current['revision'])
    rebased = {'schemaVersion': 1, 'channel': 'v3', 'baseline': dict(target), 'entries': []}
    if ledger == rebased:
        # Safe resumption after a separately fenced ledger-first transaction.
        return (state if live == target else {**state, 'release': target, 'lastCutoverAt': now}, ledger)
    need(live != target and previous == live and target['revision'] not in seen,
         'V3_RECONCILE_LEDGER_PREDECESSOR_MISMATCH')
    return {**state, 'release': target, 'lastCutoverAt': now}, rebased

# Fixed host adapter. No paths, releases, policies or commands are accepted
# from the caller. The only mutating mode is the exact owner confirmation.
import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import pwd
import secrets
import socket
import stat
import subprocess
import sys
import time
import types

P = pathlib.Path
INSTALL = P('/usr/local/lib/kmj-codebridge-release-v3')
STATE_FILE = P('/var/lib/kmj-codebridge-release/artifact-v3-state.json')
ROOT_LOCK = STATE_FILE.with_name('artifact-v3.lock')
BACKUPS = STATE_FILE.parent / 'seq175-reconciliation-backups'
POLICY = P('/etc/kmj-codebridge-release/artifact-v3-policy.json')
HOME = P('/var/lib/kmj-codebridge-signer')
SIGNER_DIR = HOME / '.local/state/kmj-codebridge/auto-sign'
LEDGER_FILE = SIGNER_DIR / 'release-sequence-ledger-v3.json'
OWNER_POLICY = HOME / '.config/kmj-codebridge/auto-sign-policy.json'
TIMER = 'kmj-codebridge-artifact-release-v3.timer'
SERVICE = 'kmj-codebridge-artifact-release-v3.service'
ACTIVE = 'zzzzzz-kmj-active-release.conf'
COMPAT = 'zzzzzzz-kmj-signed175.conf'
CONFIRM = 'OWNER_APPROVES_EXACT_SEQ175_RECONCILIATION_TIMER_PAUSED'
BASELINE_REV = '7db7944587cba8a6d70e7d6457d294128f654bdf'
RUNTIME = P('/opt/kmj-codebridge-stable/releases/5.0.0-345f69c84a65')
PINS = {
    'owner_elite_artifact_release_v3.py': '7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3',
    'owner_elite_release.py': '33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136',
    'owner_roll_signed_latest_feed_20261115.py': '3e0613f8826589c6b718e97cd227899f0fbc65cb97cd0a5aa5afe5de727aa509',
}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def pair_hook(items):
    out = {}
    for k, v in items:
        need(k not in out, 'V3_RECONCILE_DUPLICATE_FIELD')
        out[k] = v
    return out


def parse(raw):
    return json.loads(raw, object_pairs_hook=pair_hook)


def meta(st):
    return tuple(getattr(st, k) for k in ('st_dev', 'st_ino', 'st_uid', 'st_gid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns'))


def parents(file, uid=0):
    for directory in reversed(file.parents):
        st = directory.lstat()
        expected = uid if uid and (directory == HOME or HOME in directory.parents) else 0
        private = expected and directory != HOME
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == expected
             and not st.st_mode & (0o077 if private else 0o022), 'V3_RECONCILE_PARENT_UNTRUSTED')


def snapshot(file, uid=0, *, private=True, limit=65536, empty=False):
    parents(file, uid)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == uid and st.st_nlink == 1
             and not st.st_mode & (0o6077 if private else 0o6022)
             and (0 if empty else 1) <= st.st_size <= limit, 'V3_RECONCILE_FILE_UNTRUSTED')
        with os.fdopen(fd, 'rb', closefd=False) as inp:
            data = inp.read(limit+1)
        stamp = meta(st)
        need(len(data) == st.st_size and stamp == meta(os.fstat(fd)) == meta(file.lstat()),
             'V3_RECONCILE_FILE_CHANGED')
        return data, stamp
    finally:
        os.close(fd)


def sync(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def create_exclusive(file, raw, uid=0, gid=0, mode=0o600):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    created = os.fstat(fd)
    try:
        os.fchown(fd, uid, gid)
        os.fchmod(fd, mode)
        with os.fdopen(fd, 'wb', closefd=False) as out:
            out.write(raw)
            out.flush()
            os.fsync(out)
    except Exception:
        now = file.lstat()
        need((now.st_dev, now.st_ino) == (created.st_dev, created.st_ino)
             and now.st_nlink == 1 and stat.S_ISREG(now.st_mode), 'V3_RECONCILE_CREATE_CONFLICT')
        file.unlink()
        sync(file.parent)
        raise
    finally:
        os.close(fd)
    sync(file.parent)


def backup(file, original):
    # Preserve even a partially applied transaction's original ledger bytes.
    path = BACKUPS / (file.name + '.' + digest(original) + '.before')
    if os.path.lexists(path):
        need(snapshot(path, limit=64000000)[0] == original, 'V3_RECONCILE_BACKUP_CONFLICT')
    else:
        create_exclusive(path, original)


def cas_replace(file, before, value, uid=0):
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()
    if parse(before[0]) == value:
        return
    backup(file, before[0])
    temp = file.with_name('.seq175-reconcile-' + secrets.token_hex(16))
    create_exclusive(temp, raw, uid, before[1][3], stat.S_IMODE(before[1][4]))
    prepared = snapshot(temp, uid, limit=64000000)
    try:
        need(snapshot(file, uid, limit=64000000) == before, 'V3_RECONCILE_CAS_CHANGED')
        os.replace(temp, file)
        sync(file.parent)
        after = snapshot(file, uid, limit=64000000)
        need(after[0] == raw and after[1][:7] == prepared[1][:7], 'V3_RECONCILE_CAS_UNVERIFIED')
    finally:
        if os.path.lexists(temp):
            need(snapshot(temp, uid, limit=64000000) == prepared, 'V3_RECONCILE_TEMP_CHANGED')
            temp.unlink()
            sync(temp.parent)


@contextlib.contextmanager
def root_fence():
    before = snapshot(ROOT_LOCK, empty=True, limit=128)
    need(stat.S_IMODE(before[1][4]) == 0o600, 'V3_RECONCILE_ROOT_LOCK_MODE')
    fd = os.open(ROOT_LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        need(meta(os.fstat(fd)) == before[1], 'V3_RECONCILE_ROOT_LOCK_CHANGED')
        yield
        need(snapshot(ROOT_LOCK, empty=True, limit=128) == before, 'V3_RECONCILE_ROOT_LOCK_CHANGED')
    finally:
        os.close(fd)


@contextlib.contextmanager
def signer_fence(uid, gid):
    # Same legacy PID-compatible creation contract as the enrolled owner cap
    # renewal helper. Never take over an existing or recovery fence.
    file = SIGNER_DIR / 'single-flight.lock'
    parents(file, uid)
    need(not os.path.lexists(SIGNER_DIR / 'single-flight-recovery.lock'), 'V3_RECONCILE_SIGNER_RECOVERY_PENDING')
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        os.fchown(fd, uid, gid)
        os.write(fd, str(os.getpid()).encode('ascii'))
        os.fsync(fd)
        stamp = meta(os.fstat(fd))
        sync(file.parent)
        yield
    finally:
        try:
            if 'stamp' in locals():
                need(meta(file.lstat()) == stamp, 'V3_RECONCILE_SIGNER_LOCK_CHANGED')
                file.unlink()
                sync(file.parent)
        finally:
            os.close(fd)


def pinned_module(filename):
    file = INSTALL / 'scripts/production' / filename
    raw, _ = snapshot(file, private=False, limit=1048576)
    need(digest(raw) == PINS[filename], 'V3_RECONCILE_INSTALLED_PIN_MISMATCH')
    module = types.ModuleType('_reconcile_' + filename[:-3])
    module.__file__ = str(file)
    exec(compile(raw, str(file), 'exec'), module.__dict__)
    return module


def run_systemctl(*args):
    p = subprocess.run(['/usr/bin/systemctl', *args], capture_output=True, timeout=45,
                       env={'PATH':'/usr/bin:/bin','LANG':'C','SYSTEMD_PAGER':'cat'}, check=False)
    need(p.returncode == 0 and len(p.stdout) <= 65536, 'V3_RECONCILE_SYSTEMD_UNVERIFIED')
    return p.stdout.decode('utf-8').strip()


def active_state(unit):
    return run_systemctl('show', unit, '-P', 'ActiveState')


def verify_owner_policy(owner, pub, now_ms):
    expected = {
        'schema': 1, 'enabled': True, 'repo': 'kmjtechno/kmj-codebridge',
        'profile': 'owner-host-auto-sign-stable-only',
        'ownerConsent': 'AUTO_SIGN_REVIEWED_MAIN_ONLY', 'keyId': 'kmj-release-2026',
        'repoPath': str(HOME / 'source/kmj-codebridge'),
        'keyFile': str(HOME / '.config/kmj-codebridge/kmj-release-original.pem'),
        'publicKeyFile': str(HOME / '.config/kmj-codebridge/kmj-release-original.pub'),
    }
    need(exact(owner, set(expected) | {'approvedAt','expiresAt','maxSequence'})
         and type(owner['schema']) is int and owner['enabled'] is True
         and all(owner[k] == v for k,v in expected.items()), 'V3_RECONCILE_OWNER_POLICY_INVALID')
    def stamp(s):
        need(type(s) is str and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z', s), 'V3_RECONCILE_OWNER_POLICY_DATE')
        return int(datetime.datetime.fromisoformat(s[:-1] + '+00:00').timestamp()*1000)
    start, end = stamp(owner.get('approvedAt')), stamp(owner.get('expiresAt'))
    need(start <= pub['approvedAt'] <= now_ms < pub['expiresAt'] <= end
         and end-start <= 30*86400000 and type(owner.get('maxSequence')) is int
         and 175 <= pub['maxSequence'] <= owner['maxSequence'], 'V3_RECONCILE_OWNER_POLICY_INACTIVE')


def verify_signed_target(release, roller):
    key = release.trust_key()
    info, filename, blobs = roller.validated_release(TARGET['revision'], key)
    actual = {'sequence':info['sequence'], 'revision':info['revision'],
              'manifestSha256':digest(blobs['release-manifest.json']), 'archiveSha256':info['sha256']}
    need(actual == TARGET and info['version'] == '5.0.0', 'V3_RECONCILE_SIGNED_TARGET_MISMATCH')
    latest = roller.latest_current(key)
    need(latest[0] == info and latest[2] == blobs, 'V3_RECONCILE_FEED_NOT_EXACT')
    for name, raw in blobs.items():
        roller.https_bytes('latest/' + name, raw)
        roller.https_bytes(TARGET['revision'] + '/' + name, raw)
    roller.public_archive(info, filename)
    # Commit-bound backup/release marker already installed by signed updater.
    need(release.wait_for_runtime(release.parse_manifest(blobs['release-manifest.json'], TARGET['revision']), False),
         'V3_RECONCILE_RUNTIME_NOT_CURRENT')
    return actual


def binding(release):
    path = release.DIR / ACTIVE
    raw, stamp = snapshot(path, private=False, limit=16384)
    directory, revision, config = release.parse_override(raw.decode('utf-8'))
    need(directory == RUNTIME and revision == TARGET['revision'], 'V3_RECONCILE_CANONICAL_BINDING_MISMATCH')
    legacy = [n for n in os.listdir(release.DIR) if release.CONF_RE.fullmatch(n)]
    need(legacy in ([], [COMPAT]), 'V3_RECONCILE_UNEXPECTED_LEGACY_OVERRIDE')
    if legacy:
        need(snapshot(release.DIR / COMPAT, limit=16384)[0] == raw, 'V3_RECONCILE_COMPAT_CONFLICT')
    need(not os.path.lexists(release.LOCK), 'V3_RECONCILE_GATEWAY_LOCK_PRESENT')
    observed = release.retention_snapshot(revision, {'runtime_dir':directory})
    need(str(path) in observed['paths'], 'V3_RECONCILE_ACTIVE_OVERRIDE_NOT_LOADED')
    direct = release.origin_probe('DIRECT', release.gateway_port(config))
    proxy = release.origin_probe('LOCAL_NGINX', release.gateway_port(config), baseline=direct['names'])
    need(direct['commit'] == revision and proxy['commit'] == revision, 'V3_RECONCILE_GATEWAY_IDENTITY_UNVERIFIED')
    need(snapshot(path, private=False, limit=16384) == (raw,stamp)
         and release.retention_snapshot(revision, {'runtime_dir':directory}) == observed,
         'V3_RECONCILE_GATEWAY_CHANGED')
    return raw, observed


def observe(controller, release, roller, uid):
    controller.verified_sources()
    now_ms = int(time.time()*1000)
    pub = snapshot(POLICY, private=False)
    owner = snapshot(OWNER_POLICY, uid)
    state = snapshot(STATE_FILE)
    ledger = snapshot(LEDGER_FILE, uid, limit=64000000)
    pub_obj = controller.validate_policy(parse(pub[0]), now_ms)
    verify_owner_policy(parse(owner[0]), pub_obj, now_ms)
    need(not os.path.lexists(controller.DISABLED) and not os.path.lexists(controller.LEGACY_DISABLED), 'V3_RECONCILE_OWNER_DISABLED')
    spool = SIGNER_DIR / 'v3-spool'
    parents(spool / 'x', uid)
    need(set(os.listdir(spool)) <= {'archive'}, 'V3_RECONCILE_UNCONSUMED_SIGNER_BUNDLE')
    if os.path.lexists(spool / 'archive'):
        parents(spool / 'archive' / 'x', uid)
    old = parse(ledger[0])
    if old.get('baseline') != TARGET:
        need(old.get('baseline', {}).get('sequence') == 62 and old.get('baseline', {}).get('revision') == BASELINE_REV
             and len(old.get('entries', [])) == 112, 'V3_RECONCILE_OBSERVED_LEDGER_MISMATCH')
    target = verify_signed_target(release, roller)
    recorded = parse(state[0])
    if recorded.get('release', {}).get('revision') == OLD_REVISION:
        info, _, blobs = roller.validated_release(OLD_REVISION, release.trust_key())
        previous = {'sequence':info['sequence'], 'revision':info['revision'],
                    'manifestSha256':digest(blobs['release-manifest.json']), 'archiveSha256':info['sha256']}
        need(previous == recorded['release'], 'V3_RECONCILE_PREVIOUS_SIGNED_BYTES_MISMATCH')
    raw, observed = binding(release)
    next_state, next_ledger = plan(recorded, old, target, digest(pub[0]), int(time.time()))
    return dict(pub=pub, owner=owner, state=state, ledger=ledger,
                next_state=next_state, next_ledger=next_ledger, raw=raw, binding=observed)


def install_compatibility(release, proof):
    compat = release.DIR / COMPAT
    created = None
    try:
        if not os.path.lexists(compat):
            create_exclusive(compat, proof['raw'])
            created = snapshot(compat, limit=16384)
            need(created[0] == proof['raw'], 'V3_RECONCILE_COMPAT_CHANGED')
            run_systemctl('daemon-reload')
        else:
            need(snapshot(compat, limit=16384)[0] == proof['raw'], 'V3_RECONCILE_COMPAT_CONFLICT')
        raw, current = binding(release)
        need(raw == proof['raw'] and current['pid'] == proof['binding']['pid']
             and current['effective'] == proof['binding']['effective'], 'V3_RECONCILE_EFFECTIVE_BINDING_CHANGED')
        observed = release.verified_live_release()
        need(observed['sequence'] == 175 and observed['revision'] == TARGET['revision']
             and observed['pid'] == current['pid'], 'V3_RECONCILE_COMPAT_NOT_LIVE')
        return current
    except Exception:
        if created is not None:
            try:
                need(snapshot(compat, limit=16384) == created, 'V3_RECONCILE_COMPAT_CHANGED')
                compat.unlink()
                sync(compat.parent)
                run_systemctl('daemon-reload')
                raw, restored = binding(release)
                need(raw == proof['raw'] and restored['pid'] == proof['binding']['pid']
                     and restored['effective'] == proof['binding']['effective'], 'V3_RECONCILE_COMPAT_RESTORE_CHANGED')
                print('V3_SEQ175_COMPAT_ROLLBACK=PASS')
            except Exception:
                raise Blocked('V3_RECONCILE_COMPAT_ROLLBACK_UNVERIFIED') from None
        raise


def run(args):
    need(os.geteuid() == 0 and sys.platform == 'linux' and socket.gethostname().split('.')[0].lower() == 'kmj-elite', 'V3_RECONCILE_OWNER_HOST_REQUIRED')
    account = pwd.getpwnam('kmjsigner')
    uid, gid = account.pw_uid, account.pw_gid
    need(uid > 0 and gid > 0 and account.pw_dir == str(HOME) and account.pw_shell.endswith('/nologin'), 'V3_RECONCILE_SIGNER_IDENTITY')
    controller = pinned_module('owner_elite_artifact_release_v3.py')
    release = pinned_module('owner_elite_release.py')
    roller = pinned_module('owner_roll_signed_latest_feed_20261115.py')
    if not args.apply:
        proof = observe(controller, release, roller, uid)
        print('V3_SEQ175_RECONCILE=INSPECT_PASS_NO_CHANGE')
        print('GATEWAY_PID=' + str(proof['binding']['pid']))
        print('TIMER_PAUSE_REQUIRED_FOR_APPLY=YES')
        return
    with root_fence(), signer_fence(uid, gid):
        proof = observe(controller, release, roller, uid)
        # Pause standing automatic release authority to avoid a new signing
        # transaction while exact local QA and new-SHA approval remain pending.
        need(active_state(SERVICE) in ('inactive','failed'), 'V3_RECONCILE_SERVICE_BUSY')
        need(active_state(TIMER) in ('active','inactive'), 'V3_RECONCILE_TIMER_UNKNOWN')
        if active_state(TIMER) == 'active':
            run_systemctl('stop', TIMER)
        need(active_state(TIMER) == 'inactive' and active_state(SERVICE) in ('inactive','failed'), 'V3_RECONCILE_TIMER_NOT_PAUSED')
        if not os.path.lexists(BACKUPS):
            BACKUPS.mkdir(mode=0o700)
            sync(BACKUPS.parent)
        st = BACKUPS.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700, 'V3_RECONCILE_BACKUP_DIR_UNTRUSTED')
        backup(STATE_FILE, proof['state'][0])
        backup(LEDGER_FILE, proof['ledger'][0])
        need(snapshot(POLICY, private=False) == proof['pub'] and snapshot(OWNER_POLICY, uid) == proof['owner']
             and snapshot(STATE_FILE) == proof['state'] and snapshot(LEDGER_FILE, uid, limit=64000000) == proof['ledger'], 'V3_RECONCILE_ADMISSION_CHANGED')
        current = install_compatibility(release, proof)
        need(snapshot(POLICY, private=False) == proof['pub'] and snapshot(OWNER_POLICY, uid) == proof['owner'], 'V3_RECONCILE_POLICY_CHANGED')
        cas_replace(LEDGER_FILE, proof['ledger'], proof['next_ledger'], uid)
        cas_replace(STATE_FILE, proof['state'], proof['next_state'])
        final = observe(controller, release, roller, uid)
        need(parse(final['state'][0]) == proof['next_state'] and parse(final['ledger'][0]) == proof['next_ledger']
             and final['binding']['pid'] == current['pid'] and active_state(TIMER) == 'inactive', 'V3_RECONCILE_FINAL_UNVERIFIED')
        print('V3_SEQ175_RECONCILE=PASS')
        print('GATEWAY_PID_UNCHANGED=' + str(current['pid']))
        print('V3_TIMER=PAUSED_FOR_EXACT_NEXT_RELEASE_APPROVAL')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--confirm', choices=[CONFIRM])
    args = parser.parse_args()
    need(args.apply == (args.confirm == CONFIRM), 'V3_RECONCILE_OWNER_APPROVAL_REQUIRED')
    run(args)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = str(error)
        print('V3_SEQ175_RECONCILE=BLOCKED:' + (code if re.fullmatch(r'[A-Z][A-Z0-9_]{1,100}', code) else type(error).__name__))
        raise SystemExit(2) from None
