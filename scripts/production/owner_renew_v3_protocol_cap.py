#!/usr/bin/env python3
"""Owner-only monotonic renewal of both existing V3 release ceilings.

No signing, key reads, sequence reset, service restart or new enrollment.
Only the two maxSequence fields change; existing expiry and gates remain.
A partial renewal is safe: the signer intersects both ceilings. Replay
requires the same verified live journal and unchanged policy identities.
"""
import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import socket
import stat
import sys
import time

HOME = Path("/var/lib/kmj-codebridge-signer")
OWNER = HOME / ".config/kmj-codebridge/auto-sign-policy.json"
PUBLICATION = Path("/etc/kmj-codebridge-release/artifact-v3-policy.json")
STATE = Path("/var/lib/kmj-codebridge-release/artifact-v3-state.json")
ROOT_LOCK = STATE.with_name("artifact-v3.lock")
SIGNER_DIR = HOME / ".local/state/kmj-codebridge/auto-sign"
CAP = 99999
CONFIRM = "OWNER_APPROVES_PROTOCOL_MAX_CAP_KEEP_EXPIRY"
SHA = re.compile(r"[a-f0-9]{40}")
HASH = re.compile(r"[a-f0-9]{64}")


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def pairs(items):
    value = {}
    for key, item in items:
        need(key not in value, "DUPLICATE_FIELD")
        value[key] = item
    return value


def parse(raw):
    return json.loads(raw, object_pairs_hook=pairs)


def stamp(value):
    need(type(value) is str and re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z", value),
        "OWNER_DATE_INVALID")
    return int(dt.datetime.fromisoformat(value[:-1] + "+00:00").timestamp() * 1000)


def plan(owner, pub, now):
    expected = {
        "schema": 1, "enabled": True, "repo": "kmjtechno/kmj-codebridge",
        "profile": "owner-host-auto-sign-stable-only",
        "ownerConsent": "AUTO_SIGN_REVIEWED_MAIN_ONLY", "keyId": "kmj-release-2026",
        "repoPath": str(HOME / "source/kmj-codebridge"),
        "keyFile": str(HOME / ".config/kmj-codebridge/kmj-release-original.pem"),
        "publicKeyFile": str(HOME / ".config/kmj-codebridge/kmj-release-original.pub"),
    }
    need(type(owner) is dict and set(owner) == set(expected) |
         {"approvedAt", "expiresAt", "maxSequence"}
         and type(owner["schema"]) is int and owner["enabled"] is True
         and all(owner[k] == v for k, v in expected.items()),
         "OWNER_POLICY_IDENTITY_INVALID")
    need(type(pub) is dict and set(pub) == {
        "schema", "mode", "repository", "enabled", "approvedAt",
        "expiresAt", "maxSequence", "reviewers"}
         and type(pub["schema"]) is int and pub["schema"] == 3
         and pub["enabled"] is True and pub["repository"] == expected["repo"]
         and pub["mode"] == "reviewed-source-artifact-only",
         "PUBLICATION_POLICY_IDENTITY_INVALID")
    reviewers = pub["reviewers"]
    need(type(reviewers) is list and 1 <= len(reviewers) <= 20
         and all(type(r) is str and re.fullmatch(
             r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", r) for r in reviewers)
         and len({r.lower() for r in reviewers}) == len(reviewers),
         "REVIEWER_POLICY_INVALID")
    start, end = stamp(owner["approvedAt"]), stamp(owner["expiresAt"])
    need(type(now) is int and start <= now < end and end-start <= 30*86400000
         and type(pub["approvedAt"]) is int and type(pub["expiresAt"]) is int
         and start <= pub["approvedAt"] <= now < pub["expiresAt"] <= end
         and pub["expiresAt"]-pub["approvedAt"] <= 30*86400000,
         "POLICY_EXPIRY_INVALID")
    need(type(owner["maxSequence"]) is int and type(pub["maxSequence"]) is int
         and owner["maxSequence"] in (100, CAP)
         and pub["maxSequence"] in (100, CAP)
         and pub["maxSequence"] <= owner["maxSequence"],
         "POLICY_CAP_PREDECESSOR_INVALID")
    return ({**owner, "maxSequence": CAP}, {**pub, "maxSequence": CAP})


def identity(value):
    need(type(value) is dict and set(value) ==
         {"sequence", "revision", "manifestSha256", "archiveSha256"}
         and type(value["sequence"]) is int and 1 <= value["sequence"] <= CAP
         and type(value["revision"]) is str and SHA.fullmatch(value["revision"])
         and all(type(value[k]) is str and HASH.fullmatch(value[k])
                 for k in ("manifestSha256", "archiveSha256")),
         "RELEASE_IDENTITY_INVALID")
    return value


def quiescent(state, ledger, pub):
    need(type(state) is dict and set(state) == {
        "schemaVersion", "phase", "release", "lastCutoverAt", "errorCode",
        "policySha256", "cutoverFence"} and type(state["schemaVersion"]) is int
         and state["schemaVersion"] == 1 and state["phase"] == "live"
         and state["errorCode"] is None and state["cutoverFence"] is None
         and type(state["lastCutoverAt"]) is int and state["lastCutoverAt"] >= 0
         and type(state["policySha256"]) is str
         and HASH.fullmatch(state["policySha256"]), "RELEASE_TRANSACTION_NOT_LIVE")
    live = identity(state["release"])
    need(type(ledger) is dict and set(ledger) == {
        "schemaVersion", "channel", "baseline", "entries"}
         and type(ledger["schemaVersion"]) is int and ledger["schemaVersion"] == 1
         and ledger["channel"] == "v3" and type(ledger["entries"]) is list
         and len(ledger["entries"]) <= CAP, "SEQUENCE_LEDGER_INVALID")
    last = identity(ledger["baseline"])
    seen = {last["revision"]}
    for entry in ledger["entries"]:
        need(type(entry) is dict and entry.get("state") == "published",
             "SEQUENCE_TRANSACTION_PENDING")
        current = identity({k: v for k, v in entry.items() if k != "state"})
        need(current["sequence"] == last["sequence"]+1
             and current["revision"] not in seen, "SEQUENCE_LEDGER_INVALID")
        seen.add(current["revision"])
        last = current
    need(last == live and 100 <= live["sequence"] <= pub["maxSequence"],
         "RELEASE_LEDGER_MISMATCH")
    return live["sequence"]


def fields(st):
    return tuple(getattr(st, k) for k in ("st_dev", "st_ino", "st_uid", "st_gid",
                 "st_mode", "st_nlink", "st_size", "st_mtime_ns", "st_ctime_ns"))


def parents(file, uid):
    for folder in reversed(file.parents):
        s = os.lstat(folder)
        expected = uid if folder == HOME or HOME in folder.parents else 0
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == expected
             and not s.st_mode & (0o077 if expected else 0o022),
             "POLICY_PARENT_UNTRUSTED")


def snapshot(file, uid, limit=8192, empty=False, private=False):
    parents(file, uid)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == uid and s.st_nlink == 1
             and not s.st_mode & (0o6077 if private else 0o6022)
             and (0 if empty else 1) <= s.st_size <= limit,
             "POLICY_FILE_UNTRUSTED")
        with os.fdopen(fd, "rb", closefd=False) as f:
            raw = f.read(limit+1)
        need(len(raw) == s.st_size and fields(s) == fields(os.fstat(fd))
             == fields(os.lstat(file)), "POLICY_FILE_CHANGED")
        return raw, fields(s)
    finally:
        os.close(fd)


def sync(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextlib.contextmanager
def root_fence():
    before = snapshot(ROOT_LOCK, 0, 128, empty=True, private=True)
    need(stat.S_IMODE(before[1][4]) == 0o600, "RELEASE_LOCK_MODE_INVALID")
    fd = os.open(ROOT_LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        need(fields(os.fstat(fd)) == before[1]
             and snapshot(ROOT_LOCK, 0, 128, empty=True, private=True) == before,
             "RELEASE_LOCK_CHANGED")
        yield
        need(snapshot(ROOT_LOCK, 0, 128, empty=True, private=True) == before,
             "RELEASE_LOCK_CHANGED")
    finally:
        os.close(fd)


@contextlib.contextmanager
def signer_fence(uid, gid):
    file = SIGNER_DIR / "single-flight.lock"
    parents(file, uid)
    need(not os.path.lexists(SIGNER_DIR / "single-flight-recovery.lock"),
         "SIGNER_RECOVERY_PENDING")
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.fchown(fd, uid, gid)
        # Deliberately use the legacy PID fence; a crash must not auto-clear it.
        os.write(fd, str(os.getpid()).encode("ascii"))
        os.fsync(fd)
        expected = fields(os.fstat(fd))
        sync(SIGNER_DIR)
        yield
    finally:
        try:
            if "expected" in locals():
                need(fields(os.lstat(file)) == expected, "SIGNER_LOCK_CHANGED")
                os.unlink(file)
                sync(SIGNER_DIR)
        finally:
            os.close(fd)


def create(file, raw, uid, gid, mode):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.fchown(fd, uid, gid)
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb", closefd=False) as f:
            f.write(raw)
            f.flush()
            os.fsync(fd)
    finally:
        os.close(fd)
    sync(file.parent)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def replace(file, before, value, uid, backup_folder):
    old = parse(before[0])
    if old == value:
        return
    need({k: v for k, v in old.items() if k != "maxSequence"} ==
         {k: v for k, v in value.items() if k != "maxSequence"}
         and old["maxSequence"] == 100 and value["maxSequence"] == CAP,
         "RENEWAL_NOT_MONOTONIC")
    backup = backup_folder / (file.name + "." + sha(before[0]) + ".before")
    if os.path.lexists(backup):
        need(snapshot(backup, 0, private=True)[0] == before[0], "BACKUP_CONFLICT")
    else:
        create(backup, before[0], 0, 0, 0o600)
    mode, gid = stat.S_IMODE(before[1][4]), before[1][3]
    temp = file.with_name(".cap-renewal-" + secrets.token_hex(16))
    raw = (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()
    create(temp, raw, uid, gid, mode)
    prepared = snapshot(temp, uid)
    need(snapshot(file, uid) == before, "POLICY_CHANGED_BEFORE_REPLACE")
    os.replace(temp, file)
    sync(file.parent)
    after = snapshot(file, uid)
    # Rename can change ctime; verify exact bytes, inode, ownership and mode.
    need(after[0] == prepared[0] and after[1][:7] == prepared[1][:7],
         "POLICY_REPLACEMENT_UNVERIFIED")


def run(args):
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "ELITE_OWNER_REQUIRED")
    account = pwd.getpwnam("kmjsigner")
    need(account.pw_uid > 0 and account.pw_gid > 0
         and account.pw_dir == str(HOME) and account.pw_shell.endswith("/nologin"),
         "SIGNER_IDENTITY_INVALID")
    uid, gid = account.pw_uid, account.pw_gid
    with root_fence(), signer_fence(uid, gid):
        owner = snapshot(OWNER, uid, private=True)
        pub = snapshot(PUBLICATION, 0)
        state = snapshot(STATE, 0, private=True)
        ledger_file = SIGNER_DIR / "release-sequence-ledger-v3.json"
        ledger = snapshot(ledger_file, uid, 64000000, private=True)
        new_owner, new_pub = plan(parse(owner[0]), parse(pub[0]), int(time.time()*1000))
        current = quiescent(parse(state[0]), parse(ledger[0]), parse(pub[0]))
        print("CURRENT_SEQUENCE=" + str(current))
        print("OWNER_CAP=" + str(parse(owner[0])["maxSequence"]))
        print("PUBLICATION_CAP=" + str(parse(pub[0])["maxSequence"]))
        print("PROPOSED_CAP=" + str(CAP))
        print("EXPIRY_AND_REVIEWERS_UNCHANGED=YES")
        if not args.apply:
            print("V3_CAP_RENEWAL=INSPECT_ONLY")
            return
        backup = STATE.parent / "cap-renewal-backups"
        if not os.path.lexists(backup):
            os.mkdir(backup, 0o700)
            sync(backup.parent)
        s = os.lstat(backup)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
             and stat.S_IMODE(s.st_mode) == 0o700, "BACKUP_DIR_UNTRUSTED")
        # Owner first: until publication is renewed the effective cap stays
        # 100. Interruption is resumable without decreasing either ceiling.
        need(snapshot(STATE, 0, private=True) == state
             and snapshot(ledger_file, uid, 64000000, private=True) == ledger,
             "RELEASE_JOURNAL_CHANGED")
        replace(OWNER, owner, new_owner, uid, backup)
        need(parse(snapshot(OWNER, uid, private=True)[0]) == new_owner
             and snapshot(STATE, 0, private=True) == state
             and snapshot(ledger_file, uid, 64000000, private=True) == ledger,
             "RENEWAL_INTERMEDIATE_UNVERIFIED")
        replace(PUBLICATION, pub, new_pub, 0, backup)
        need(parse(snapshot(PUBLICATION, 0)[0]) == new_pub
             and parse(snapshot(OWNER, uid, private=True)[0]) == new_owner
             and snapshot(STATE, 0, private=True) == state
             and snapshot(ledger_file, uid, 64000000, private=True) == ledger,
             "RENEWAL_FINAL_UNVERIFIED")
        plan(new_owner, new_pub, int(time.time()*1000))
        print("V3_CAP_RENEWAL=PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm", choices=[CONFIRM])
    args = parser.parse_args()
    need(args.apply == (args.confirm == CONFIRM), "OWNER_APPROVAL_REQUIRED")
    run(args)


if __name__ == "__main__":
    try:
        main()
    except (Blocked, OSError, ValueError, TypeError, KeyError) as error:
        print("V3_CAP_RENEWAL=BLOCKED:" + (
            str(error) if isinstance(error, Blocked) else "HOST_EVIDENCE_UNVERIFIED"))
        sys.exit(2)
    finally:
        print("SIGNING=NOT_ATTEMPTED KEY_READ=NO JOURNAL_MUTATION=NONE")
