#!/usr/bin/env python3
"""Owner-reviewed, one-case V1 Main Platform helper-pin upgrade for KMJ-elite.

Never deploys, changes approval, signs, restarts services or modifies journals.
Source-only until independent protected merge, exact-head CI and owner action.
"""
from __future__ import annotations

import argparse
import fcntl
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
from urllib.request import Request, urlopen
from urllib.parse import urlparse

ROOT = Path("/usr/local/libexec/kmj-fast-release")
OPERATOR = ROOT / "elite_fast_release.py"
HELPER = ROOT / "owner-release-main-platform.sh"
LOCK = Path("/run/lock/kmj-main-platform-production-release.lock")
BACKUP_OPERATOR = ROOT / "elite_fast_release.py.before-recovery-pin-20261218"
BACKUP_HELPER = ROOT / "owner-release-main-platform.sh.before-recovery-pin-20261218"
OLD_OPERATOR = "0075d5b2a14036f4225eb6326abbd103e9696dec7f377c1f7f2ac383d0f78b0f"
NEW_OPERATOR = "59ceb1ce258864f7ea2115af6867b283a8b22eff08af2b4f0d06bca785eefecd"
OLD_HELPER = "325b24d32ebcf01b42994276a7beb550ed72c69cb044f8ffab03db6f1e218cec"
NEW_HELPER = "0e36c257575fc2d747fea12ae3418b8752d5637895c891811c04caedf1b8f129"
MAIN_COMMIT = "4df7a16509d1a5107fb23cd47d95b48a18bfebd1"
SOURCE_PATH = "scripts/production/elite_fast_release_v1_recovery_fixed.py"
HELPER_PATH = "scripts/operations/owner-release-main-platform.sh"
CONFIRM = "--confirm-owner-reviewed-v1-recovery-pin-upgrade"
HEX40 = re.compile(r"^[0-9a-f]{40}$")


class Blocked(Exception):
    pass


def need(value, code):
    if not value:
        raise Blocked(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def root_elite():
    need(os.geteuid() == 0 and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "ELITE_ROOT_REQUIRED")


def trusted_parents(path):
    for parent in (*reversed(path.parents),):
        st = parent.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
             "ROOT_PARENT_UNTRUSTED")


def read_trusted(path, max_bytes=120000, executable=None):
    trusted_parents(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
             and not st.st_mode & 0o022 and 0 < st.st_size <= max_bytes,
             "ROOT_FILE_UNTRUSTED")
        if executable is not None:
            need(bool(st.st_mode & 0o100) == executable, "ROOT_FILE_MODE_UNEXPECTED")
        with os.fdopen(os.dup(fd), "rb") as f:
            raw = f.read(max_bytes + 1)
        after = os.fstat(fd)
        need(len(raw) == st.st_size and (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)
             == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns),
             "ROOT_FILE_CHANGED")
        return raw, stat.S_IMODE(st.st_mode)
    finally:
        os.close(fd)


def fetch_exact(url, expected):
    request = Request(url, headers={"User-Agent": "KMJ-Owner-Reviewed-V1-Pin-Upgrade"})
    try:
        with urlopen(request, timeout=25) as response:
            location = urlparse(response.geturl())
            need(location.scheme == "https" and location.hostname == "raw.githubusercontent.com"
                 and response.geturl() == url, "SOURCE_REDIRECT_BLOCKED")
            raw = response.read(120001)
    except (OSError, TimeoutError, ValueError):
        raise Blocked("REVIEWED_SOURCE_NOT_AVAILABLE") from None
    need(100 < len(raw) <= 120000 and digest(raw) == expected, "REVIEWED_SOURCE_PIN_MISMATCH")
    return raw


def checked_sources(reviewed):
    need(bool(HEX40.fullmatch(reviewed)), "REVIEWED_MERGE_SHA_REQUIRED")
    url = "https://api.github.com/repos/kmjtechno/kmj-codebridge/git/ref/heads/main"
    try:
        with urlopen(Request(url, headers={"User-Agent": "KMJ-Owner-Reviewed-V1-Pin-Upgrade"}),
                     timeout=20) as response:
            obj = json.load(response)
    except (OSError, ValueError, KeyError):
        raise Blocked("CURRENT_PROTECTED_MAIN_UNVERIFIED") from None
    need(obj.get("object", {}).get("sha") == reviewed, "REVIEWED_MERGE_NOT_CURRENT_MAIN")
    operator = fetch_exact(
        "https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/" + reviewed + "/" + SOURCE_PATH,
        NEW_OPERATOR)
    helper = fetch_exact(
        "https://raw.githubusercontent.com/kmjtechno/kmj-main-platform/" + MAIN_COMMIT + "/" + HELPER_PATH,
        NEW_HELPER)
    return operator, helper


def state():
    old_op, op_mode = read_trusted(OPERATOR)
    old_helper, helper_mode = read_trusted(HELPER)
    op_sha, helper_sha = digest(old_op), digest(old_helper)
    need(op_sha in (OLD_OPERATOR, NEW_OPERATOR) and helper_sha in (OLD_HELPER, NEW_HELPER),
         "EXACT_INSTALLED_PREDECESSOR_MISMATCH")
    need((op_sha, helper_sha) in ((OLD_OPERATOR, OLD_HELPER),
                                (OLD_OPERATOR, NEW_HELPER),
                                (NEW_OPERATOR, NEW_HELPER)), "PAIR_STATE_UNTRUSTED")
    return (old_op, op_mode), (old_helper, helper_mode), op_sha, helper_sha


def fsync_root():
    fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def backup_once(path, raw, mode):
    if path.exists() or path.is_symlink():
        existing, existing_mode = read_trusted(path)
        need(existing == raw and existing_mode == 0o600, "BACKUP_CONFLICT")
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(os.dup(fd), "wb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
    finally:
        os.close(fd)
    verified, backup_mode = read_trusted(path)
    need(verified == raw and backup_mode == 0o600, "BACKUP_READBACK_FAILED")
    fsync_root()


def atomic_replace(path, before, after, mode):
    # Root-private directory; staged inode is verified before atomic rename.
    fd, name = tempfile.mkstemp(prefix=".reviewed-v1-recovery-", dir=ROOT)
    try:
        with os.fdopen(fd, "wb") as f:
            os.fchmod(f.fileno(), mode)
            f.write(after)
            f.flush()
            os.fsync(f.fileno())
        pending, pending_mode = read_trusted(Path(name))
        need(pending == after and pending_mode == mode, "STAGE_READBACK_FAILED")
        existing, existing_mode = read_trusted(path)
        need(existing == before and existing_mode == mode, "PREDECESSOR_MOVED")
        os.replace(name, path)
        fsync_root()
        installed, installed_mode = read_trusted(path)
        need(installed == after and installed_mode == mode, "INSTALLED_READBACK_FAILED")
    finally:
        if os.path.exists(name):
            os.unlink(name)


def release_lock():
    # Same lock used by the installed stage/recovery helpers; never unlink it.
    trusted_parents(ROOT)
    st = LOCK.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
         and stat.S_IMODE(st.st_mode) == 0o600, "PRODUCTION_LOCK_UNTRUSTED")
    fd = os.open(LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    current = os.fstat(fd)
    need((current.st_dev, current.st_ino) == (st.st_dev, st.st_ino),
         "PRODUCTION_LOCK_DRIFT")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise Blocked("PRODUCTION_RELEASE_BUSY") from None
    return fd


def apply_upgrade(new_op, new_helper):
    fd = release_lock()
    try:
        (old_op, op_mode), (old_helper, helper_mode), op_sha, helper_sha = state()
        if op_sha == NEW_OPERATOR:
            print("V1_RECOVERY_PIN_UPGRADE=ALREADY_CURRENT")
            return
        need(op_sha == OLD_OPERATOR, "OPERATOR_PREDECESSOR_CHANGED")
        # Do not guess at partial state. A prior pinned backup is mandatory.
        if helper_sha == NEW_HELPER:
            original_helper, bmode = read_trusted(BACKUP_HELPER)
            need(digest(original_helper) == OLD_HELPER and bmode == 0o600,
                 "PARTIAL_UPGRADE_REQUIRES_OWNER_RECONCILIATION")
            backup_once(BACKUP_OPERATOR, old_op, op_mode)
        else:
            backup_once(BACKUP_OPERATOR, old_op, op_mode)
            backup_once(BACKUP_HELPER, old_helper, helper_mode)
            atomic_replace(HELPER, old_helper, new_helper, helper_mode)
        # Old dispatcher + new helper intentionally fails closed until this step.
        atomic_replace(OPERATOR, old_op, new_op, op_mode)
        _, _, final_op, final_helper = state()
        need((final_op, final_helper) == (NEW_OPERATOR, NEW_HELPER),
             "FINAL_PAIR_NOT_VERIFIED")
        check = subprocess.run(
            ["/usr/bin/python3", "-I", "-B", str(OPERATOR),
             "--project", "main-platform", "--action", "inspect"],
            capture_output=True, text=True, timeout=20, cwd="/",
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"}, check=False)
        need(check.returncode == 0 and
             "FAST_RELEASE=MAIN_PLATFORM_ADAPTER_READY_READ_ONLY" in check.stdout,
             "POST_UPGRADE_INSPECT_NOT_READY")
        print("V1_RECOVERY_PIN_UPGRADE=PASS_INSPECT_ONLY")
        print("PRODUCTION_RELEASE_CHANGED=NO")
        print("PREPARE_APPROVED=NO")
    finally:
        os.close(fd)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Reviewed Elite V1 recovery-pin upgrade; no deployment")
    parser.add_argument("--reviewed-codebridge-sha", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument(CONFIRM, action="store_true")
    args = parser.parse_args(argv)
    need(args.apply == args.confirm_owner_reviewed_v1_recovery_pin_upgrade,
         "OWNER_CONFIRMATION_REQUIRED")
    root_elite()
    new_op, new_helper = checked_sources(args.reviewed_codebridge_sha)
    _, _, op_sha, helper_sha = state()
    if not args.apply:
        print("V1_RECOVERY_PIN_PREFLIGHT=" +
              ("CURRENT" if op_sha == NEW_OPERATOR else
               "PARTIAL_REVIEW_REQUIRED" if helper_sha == NEW_HELPER else "READY"))
        print("PRODUCTION_RELEASE_CHANGED=NO")
        return 0
    apply_upgrade(new_op, new_helper)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (Blocked, OSError, subprocess.TimeoutExpired) as error:
        print("V1_RECOVERY_PIN_UPGRADE=BLOCKED:" +
              (str(error) if isinstance(error, Blocked) else "FIXED_HOST_OPERATION_FAILED"))
        raise SystemExit(2)
