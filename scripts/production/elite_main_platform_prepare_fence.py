#!/usr/bin/env python3
"""Root-only fixed prepare reservation storage; no deployment or approval writes.

The enrolled root dispatcher must check this reservation while holding its
reviewed release exclusion lock. A reservation alone grants no authority.
"""
import json
import os
import re
import socket
import stat

DIRECTORY = ("var", "lib", "kmj-main-platform-prepare-fence")
NAME = "pending.json"
READY = "reservation-durable.json"
CONSUMED = "dispatch-consumed.json"
KEYS = {"project", "action", "candidateSha", "expectedStagingSha",
        "expectedLiveRelease", "approvalDigest"}


def canonical(record):
    if (type(record) is not dict or set(record) != KEYS
            or record["project"] != "kmj-main-platform"
            or record["action"] != "fixed-staging-deploy"
            or not all(type(record[k]) is str and re.fullmatch(r"[a-f0-9]{40}", record[k])
                       for k in ("candidateSha", "expectedStagingSha"))
            or type(record["approvalDigest"]) is not str
            or not re.fullmatch(r"[a-f0-9]{64}", record["approvalDigest"])
            or type(record["expectedLiveRelease"]) is not str
            or not re.fullmatch(r"platform-[a-f0-9]{12}", record["expectedLiveRelease"])
            or record["candidateSha"] == record["expectedStagingSha"]
            or record["expectedLiveRelease"] == "platform-" + record["candidateSha"][:12]):
        raise ValueError("INVALID_PREPARE_RESERVATION")
    return (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode("ascii")


def _trusted_directory(fd, uid, private):
    st = os.fstat(fd)
    if (not stat.S_ISDIR(st.st_mode) or st.st_uid != uid
            or st.st_mode & (0o7077 if private else 0o7022)):
        raise ValueError("UNTRUSTED_PREPARE_FENCE_DIRECTORY")


def _open_root_directory():
    if os.geteuid() != 0 or socket.gethostname().split(".")[0] != "KMJ-elite":
        raise ValueError("ELITE_ROOT_REQUIRED")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    fd = os.open("/", flags)
    try:
        _trusted_directory(fd, 0, False)
        for i, part in enumerate(DIRECTORY):
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
            _trusted_directory(fd, 0, i == len(DIRECTORY) - 1)
        return fd
    except BaseException:
        os.close(fd)
        raise


def _exists(fd, name):
    try:
        os.stat(name, dir_fd=fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def _write_once(fd, name, raw, uid):
    try:
        out = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
                      | os.O_CLOEXEC, 0o600, dir_fd=fd)
    except FileExistsError:
        return False
    # Keep even a partial marker on write/fsync failure. Never unlink it.
    with os.fdopen(out, "wb") as stream:
        st = os.fstat(stream.fileno())
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != uid or st.st_nlink != 1
                or stat.S_IMODE(st.st_mode) != 0o600):
            raise ValueError("UNTRUSTED_PREPARE_FENCE_FILE")
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(fd)
    return True


def _reserve(fd, record, uid):
    raw = canonical(record)
    _trusted_directory(fd, uid, True)
    # A lost pending file cannot resurrect an admitted or consumed attempt.
    if _exists(fd, READY) or _exists(fd, CONSUMED):
        return False
    if not _write_once(fd, NAME, raw, uid):
        return False
    # This marker is created only after the pending file AND its directory
    # were successfully synchronized. A pending-only crash is never admitted.
    # A failed READY write remains uncertain; the root caller must never
    # dispatch on an exception or retry automatically.
    return _write_once(fd, READY, raw, uid)


def _matches_file(fd, name, record, uid):
    expected = canonical(record)
    _trusted_directory(fd, uid, True)
    try:
        inp = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                      | os.O_CLOEXEC, dir_fd=fd)
    except OSError:
        return False
    with os.fdopen(inp, "rb") as stream:
        before = os.fstat(stream.fileno())
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != uid
                or before.st_nlink != 1 or stat.S_IMODE(before.st_mode) != 0o600
                or before.st_size != len(expected)):
            return False
        raw = stream.read(len(expected) + 1)
        after = os.fstat(stream.fileno())
        try:
            current = os.stat(name, dir_fd=fd, follow_symlinks=False)
        except OSError:
            return False
        fields = lambda s: (s.st_dev, s.st_ino, s.st_uid, s.st_mode,
                            s.st_nlink, s.st_size, s.st_ctime_ns)
        if fields(before) != fields(after) or fields(after) != fields(current):
            return False
        return raw == expected


def _matches(fd, record, uid):
    return (_matches_file(fd, NAME, record, uid)
            and _matches_file(fd, READY, record, uid))


def reserve_root(record):
    fd = _open_root_directory()
    try:
        return _reserve(fd, record, 0)
    finally:
        os.close(fd)


def matches_root(record):
    fd = _open_root_directory()
    try:
        return _matches(fd, record, 0)
    finally:
        os.close(fd)

def _consume(fd, record, uid):
    """Single durable claim, not authorization or proof of staging success.

    Caller must already hold the reviewed release exclusion lock, verify all
    protected source and staging gates, and recheck both predecessor pointers.
    On any uncertainty keep both markers and require owner reconciliation.
    """
    raw = canonical(record)
    _trusted_directory(fd, uid, True)
    if not _matches(fd, record, uid):
        return False
    if not _write_once(fd, CONSUMED, raw, uid):
        return False
    # If protected state unexpectedly changed during the claim, fail closed.
    return _matches(fd, record, uid)


PRODUCTION_LOCK = "/run/lock/kmj-main-platform-production-release.lock"
STAGING_LOCK = "/run/kmj-main-platform-staging/deploy.lock"


def _lock_identity(fd, path, uid):
    before = os.fstat(fd)
    current = os.stat(path, follow_symlinks=False)
    for item in (before, current):
        if (not stat.S_ISREG(item.st_mode) or item.st_uid != uid
                or item.st_nlink != 1 or stat.S_IMODE(item.st_mode) != 0o600):
            raise ValueError("UNTRUSTED_PREPARE_LOCK")
    if (before.st_dev, before.st_ino) != (current.st_dev, current.st_ino):
        raise ValueError("PREPARE_LOCK_IDENTITY_DRIFT")
    return before.st_dev, before.st_ino


def _claim_locked(fd, record, uid, production_fd, staging_fd, production_path, staging_path):
    """Internal runner-only primitive, with both locks inherited from the runner.

    Never open a second lock descriptor here or start a systemd job while
    holding the staging lock. The enrolled runner owns both open file
    descriptions and must retain them through its guarded pointer swap and
    readback. Acquiring on the inherited descriptor keeps the lock on that
    shared open file description until the runner releases it.
    """
    import fcntl

    prod = _lock_identity(production_fd, production_path, uid)
    stage = _lock_identity(staging_fd, staging_path, uid)
    if prod == stage:
        raise ValueError("PREPARE_LOCK_ALIAS")
    # Fixed acquisition order: production then staging. Never block or retry.
    fcntl.flock(production_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    fcntl.flock(staging_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if (_lock_identity(production_fd, production_path, uid) != prod
            or _lock_identity(staging_fd, staging_path, uid) != stage):
        raise ValueError("PREPARE_LOCK_IDENTITY_DRIFT")
    accepted = _consume(fd, record, uid)
    if (_lock_identity(production_fd, production_path, uid) != prod
            or _lock_identity(staging_fd, staging_path, uid) != stage):
        raise ValueError("PREPARE_LOCK_IDENTITY_DRIFT")
    return accepted


def consume_root(record):
    """Requires enrolled runner's inherited fd 8 (production) and 9 (staging).

    This does not grant permission to start the runner, attest CI, change
    approval or perform a swap. Caller must independently revalidate the
    exact protected approval and predecessor under the same locks.
    """
    fd = _open_root_directory()
    try:
        return _claim_locked(fd, record, 0, 8, 9, PRODUCTION_LOCK, STAGING_LOCK)
    finally:
        os.close(fd)
