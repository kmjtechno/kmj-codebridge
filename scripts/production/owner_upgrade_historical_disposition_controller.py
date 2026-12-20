#!/usr/bin/env python3
"""Owner-only source upgrade for the exact historical disposition controller.
Never enrolls trust, writes release journals, signs, starts units or deploys.
Run only from the independently reviewed protected merge, after verifying its
installer digest. The installed old dispatcher and new source are byte-pinned.
"""
import argparse
from contextlib import ExitStack, contextmanager
import fcntl
import hashlib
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

ROOT = Path("/usr/local/libexec/kmj-fast-release")
STATE = Path("/var/lib/kmj-main-platform/release-prepare")
PRODUCTION_LOCK = Path("/run/lock/kmj-main-platform-production-release.lock")
STAGING_LOCK = Path("/run/lock/kmj-stage-root-prepare.lock")
PREDECESSOR = "ba82d12ce71542d75982ba3e4065f87b24b687ee2c2eab8ff88285a6bfc29fb1"
APP = "elite_fast_release_v2.py"
PINS = {
    APP: "447f0585d607f6d631c03ddef686d579c1b532019e3c60afffb6ea9ea67270c5",
    "main_prepare_disposition_auth.py": "6a9f5fc7c9a8f70d4d670a715657f99d9393aacfe1c9e18ad184c4103c66cdce",
    "main_prepare_reconciliation_controller.py": "7b7c0b7cf7cb63815fc9c25f2a88c0c8925493da29b36151dfc93b56b43b6276",
}
BACKUP = "elite_fast_release_v2.pre-disposition-" + PREDECESSOR[:12] + ".py"
POLICY = "historical-disposition-policy.json"
CONTROLLER = "main_prepare_reconciliation_controller.py"
PREVIOUS_CONTROLLER = "25bb1ade62bf36f12c9390c376dbb3989d479a3f600e0c82bc0bb79d93620258"
CONTROLLER_BACKUP = "main_prepare_reconciliation_controller.pre-owner-candidate.py"
REQUEST = ROOT / "historical-reconciliation-request"
LEDGER = STATE / "historical-disposition-724fd3dd6681a01bf0af9c92abf8b163b654a406"
CAP = 100000

class Blocked(Exception):
    pass

def need(ok, reason):
    if not ok:
        raise Blocked(reason)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def ident(st):
    return (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_nlink,
            st.st_size, st.st_mtime_ns, st.st_ctime_ns)

def dir_fd(path):
    for item in (*path.parents, path):
        st = item.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and
             (not st.st_mode & 0o022 or
              item == Path("/run/lock") and stat.S_IMODE(st.st_mode) == 0o1777),
             "DISPOSITION_UPGRADE_DIRECTORY_UNTRUSTED")
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        need(ident(os.fstat(fd)) == ident(path.lstat()),
             "DISPOSITION_UPGRADE_DIRECTORY_DRIFT")
        return fd
    except BaseException:
        os.close(fd)
        raise

def read_at(dfd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC,
                 dir_fd=dfd)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
             and not st.st_mode & 0o022 and 0 < st.st_size <= CAP,
             "DISPOSITION_UPGRADE_FILE_UNTRUSTED")
        raw = stream.read(CAP + 1)
        need(len(raw) == st.st_size and ident(st) == ident(os.fstat(stream.fileno()))
             == ident(os.stat(name, dir_fd=dfd, follow_symlinks=False)),
             "DISPOSITION_UPGRADE_FILE_DRIFT")
        return raw, st

def absent(dfd, name):
    try:
        os.stat(name, dir_fd=dfd, follow_symlinks=False)
    except FileNotFoundError:
        return True
    return False

def fetch(ref, name, pin):
    url = ("https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/" +
           ref + "/scripts/production/" + name)
    request = Request(url, headers={"User-Agent": "KMJ-Owner-Historical-Upgrade"})
    with urlopen(request, timeout=20) as response:
        target = urlparse(response.geturl())
        need(target.scheme == "https" and target.hostname == "raw.githubusercontent.com"
             and response.geturl() == url, "DISPOSITION_UPGRADE_SOURCE_REDIRECT")
        raw = response.read(CAP + 1)
    need(0 < len(raw) <= CAP and digest(raw) == pin,
         "DISPOSITION_UPGRADE_SOURCE_PIN_MISMATCH")
    compile(raw, name, "exec")
    return raw

@contextmanager
def fixed_lock(path):
    dfd = dir_fd(path.parent)
    try:
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK |
                     os.O_CLOEXEC, dir_fd=dfd)
        try:
            st = os.fstat(fd)
            need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
                 and stat.S_IMODE(st.st_mode) == 0o600,
                 "DISPOSITION_UPGRADE_LOCK_UNTRUSTED")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            need(ident(st) == ident(path.lstat()), "DISPOSITION_UPGRADE_LOCK_DRIFT")
            yield fd
            need(ident(st) == ident(path.lstat()), "DISPOSITION_UPGRADE_LOCK_DRIFT")
        finally:
            os.close(fd)
    finally:
        os.close(dfd)

def create_or_identical(dfd, name, raw, mode):
    if not absent(dfd, name):
        current, st = read_at(dfd, name)
        need(current == raw and stat.S_IMODE(st.st_mode) == mode,
             "DISPOSITION_UPGRADE_EXISTING_CONFLICT")
        return
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW |
                 os.O_CLOEXEC, mode, dir_fd=dfd)
    with os.fdopen(fd, "wb") as stream:
        os.fchmod(stream.fileno(), mode)
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(dfd)
    need(read_at(dfd, name)[0] == raw, "DISPOSITION_UPGRADE_READBACK")

def verify_protected_source(old, ref):
    # Only previously installed, immutable dispatcher bytes are executed.
    need(digest(old) == PREDECESSOR, "DISPOSITION_UPGRADE_PREDECESSOR_MISMATCH")
    previous = types.ModuleType("kmj_disposition_upgrade_predecessor")
    previous.__file__ = str(ROOT / APP)
    exec(compile(old, previous.__file__, "exec"), previous.__dict__)
    head = previous.github_json("/repos/kmjtechno/kmj-codebridge/git/ref/heads/main")
    need(head.get("object", {}).get("sha") == ref, "DISPOSITION_UPGRADE_MAIN_DRIFT")
    spec = previous.PROJECTS["codebridge"]
    previous.verify_exact_main_ci(spec["repo"], ref, spec["required_workflows"])
    head = previous.github_json("/repos/kmjtechno/kmj-codebridge/git/ref/heads/main")
    need(head.get("object", {}).get("sha") == ref, "DISPOSITION_UPGRADE_MAIN_DRIFT")

def replace_dispatcher(dfd, old, old_stat, raw, *, target=APP):
    temp_fd, path = tempfile.mkstemp(prefix=".historical-disposition-upgrade-", dir=ROOT)
    name = Path(path).name
    try:
        with os.fdopen(temp_fd, "wb") as stream:
            os.fchmod(stream.fileno(), stat.S_IMODE(old_stat.st_mode))
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        need(read_at(dfd, name)[0] == raw, "DISPOSITION_UPGRADE_TEMP_READBACK")
        current, st = read_at(dfd, target)
        need(current == old and ident(st) == ident(old_stat),
             "DISPOSITION_UPGRADE_PREDECESSOR_DRIFT")
        os.replace(name, target, src_dir_fd=dfd, dst_dir_fd=dfd)
        os.fsync(dfd)
        need(read_at(dfd, target)[0] == raw, "DISPOSITION_UPGRADE_READBACK")
    finally:
        if not absent(dfd, name):
            os.unlink(name, dir_fd=dfd)
            os.fsync(dfd)

def run(ref, apply):
    need(os.geteuid() == 0 and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "DISPOSITION_UPGRADE_ELITE_ROOT_REQUIRED")
    need(re.fullmatch("[a-f0-9]{40}", ref) is not None, "DISPOSITION_UPGRADE_REF_REQUIRED")
    payload = {name: fetch(ref, name, pin) for name, pin in PINS.items()}
    with ExitStack() as stack:
        state = dir_fd(STATE)
        stack.callback(os.close, state)
        need(stat.S_IMODE(os.fstat(state).st_mode) == 0o700,
             "DISPOSITION_UPGRADE_STATE_UNTRUSTED")
        fcntl.flock(state, fcntl.LOCK_EX | fcntl.LOCK_NB)
        need(ident(os.fstat(state)) == ident(STATE.lstat()),
             "DISPOSITION_UPGRADE_STATE_DRIFT")
        stack.enter_context(fixed_lock(PRODUCTION_LOCK))
        stack.enter_context(fixed_lock(STAGING_LOCK))
        dfd = dir_fd(ROOT)
        stack.callback(os.close, dfd)
        old, old_st = read_at(dfd, APP)
        if digest(old) == PINS[APP]:
            predecessor, predecessor_st = read_at(dfd, BACKUP)
            need(digest(predecessor) == PREDECESSOR and
                 stat.S_IMODE(predecessor_st.st_mode) == 0o600,
                 "DISPOSITION_UPGRADE_BACKUP_REQUIRED")
            for name, raw in payload.items():
                if name != CONTROLLER:
                    need(read_at(dfd, name)[0] == raw, "DISPOSITION_UPGRADE_READBACK")
            controller, controller_st = read_at(dfd, CONTROLLER)
            need(stat.S_IMODE(controller_st.st_mode) == 0o644,
                 "DISPOSITION_UPGRADE_CONTROLLER_MODE")
            if controller == payload[CONTROLLER]:
                print("DISPOSITION_UPGRADE=ALREADY_IDENTICAL")
                return
            need(digest(controller) == PREVIOUS_CONTROLLER,
                 "DISPOSITION_UPGRADE_CONTROLLER_PREDECESSOR_MISMATCH")
            # New target requires new independent authorization.
            def no_authorization():
                need(absent(dfd, POLICY),
                     "DISPOSITION_UPGRADE_EXISTING_POLICY_REVIEW_REQUIRED")
                for path in (REQUEST, LEDGER):
                    if os.path.lexists(path):
                        fd = dir_fd(path)
                        try:
                            need(stat.S_IMODE(os.fstat(fd).st_mode) == 0o700
                                 and not os.listdir(fd),
                                 "DISPOSITION_UPGRADE_EXISTING_AUTHORIZATION")
                        finally:
                            os.close(fd)
            no_authorization()
            verify_protected_source(predecessor, ref)
            if not absent(dfd, CONTROLLER_BACKUP):
                previous, previous_st = read_at(dfd, CONTROLLER_BACKUP)
                need(previous == controller and stat.S_IMODE(previous_st.st_mode) == 0o600,
                     "DISPOSITION_UPGRADE_EXISTING_CONFLICT")
            if not apply:
                print("DISPOSITION_UPGRADE=READY_READ_ONLY")
                return
            create_or_identical(dfd, CONTROLLER_BACKUP, controller, 0o600)
            verify_protected_source(predecessor, ref)
            no_authorization()
            replace_dispatcher(dfd, controller, controller_st, payload[CONTROLLER],
                               target=CONTROLLER)
            print("DISPOSITION_UPGRADE=INSTALLED_TRUST_NOT_ENROLLED")
            return
        need(digest(old) == PREDECESSOR, "DISPOSITION_UPGRADE_PREDECESSOR_MISMATCH")
        need(absent(dfd, POLICY), "DISPOSITION_UPGRADE_EXISTING_POLICY_REVIEW_REQUIRED")
        verify_protected_source(old, ref)
        for name, raw in payload.items():
            if name != APP and not absent(dfd, name):
                existing, st = read_at(dfd, name)
                need(existing == raw and stat.S_IMODE(st.st_mode) == 0o644,
                     "DISPOSITION_UPGRADE_EXISTING_CONFLICT")
        if not absent(dfd, BACKUP):
            previous, st = read_at(dfd, BACKUP)
            need(previous == old and stat.S_IMODE(st.st_mode) == 0o600,
                 "DISPOSITION_UPGRADE_EXISTING_CONFLICT")
        if not apply:
            print("DISPOSITION_UPGRADE=READY_READ_ONLY")
            return
        create_or_identical(dfd, BACKUP, old, 0o600)
        for name, raw in payload.items():
            if name != APP:
                create_or_identical(dfd, name, raw, 0o644)
        need(absent(dfd, POLICY), "DISPOSITION_UPGRADE_EXISTING_POLICY_REVIEW_REQUIRED")
        verify_protected_source(old, ref)
        replace_dispatcher(dfd, old, old_st, payload[APP])
        print("DISPOSITION_UPGRADE=INSTALLED_TRUST_NOT_ENROLLED")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--reviewed-codebridge-sha", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm-reviewed-historical-controller-upgrade", action="store_true")
    args = parser.parse_args()
    need(args.apply == args.confirm_reviewed_historical_controller_upgrade,
         "DISPOSITION_UPGRADE_OWNER_CONFIRMATION_REQUIRED")
    run(args.reviewed_codebridge_sha, args.apply)

if __name__ == "__main__":
    try:
        main()
    except (Blocked, OSError, ValueError, TypeError, KeyError, RuntimeError) as exc:
        print("DISPOSITION_UPGRADE=BLOCKED:" +
              (str(exc) if isinstance(exc, Blocked) else "LOCAL_GUARD_EXCEPTION"))
        sys.exit(2)
    finally:
        print("TRUST_ENROLLMENT=NOT_PERFORMED SIGNING=NOT_PERFORMED RELEASE_ADMISSION=NOT_GRANTED PRODUCTION_MUTATION=NO")
