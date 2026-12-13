#!/usr/bin/env python3
"""Owner-reviewed repeatable successor to the fixed V3 alignment operation.

No second publisher, timer installation, signing, restart or automatic
activation. Keep every previous binding for independent rollback review.
Use the existing V3 lock; refuse incomplete or ambiguous transactions.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import types

CURRENT = Path("/opt/kmj-codebridge-stable/current")
RELEASES = CURRENT.parent / "releases"
LOCK = Path("/var/lib/kmj-codebridge-release/artifact-v3.lock")
ALIGN = "scripts/production/owner_align_elite_v3_supervisors_4c7d.py"
ALIGN_BLOB = "5c8b0b386934d54b5d3f97292a35994db157d51a"
LEGACY = "zzzzzzzzzzzzzzzzzz-kmj-v3-4c7d-exact-supervisor.conf"
PREFIX = "zzzzzzzzzzzzzzzzzz-kmj-v3-rollover-"
CONFIRM = "--confirm-owner-reviewed-v3-supervisor-rollover"


def need(ok, code):
    if not ok:
        raise ValueError(code)


def drop_name(sequence, revision):
    need(type(sequence) is int and 1 <= sequence <= 99999
         and type(revision) is str
         and re.fullmatch(r"[a-f0-9]{40}", revision) is not None,
         "V3_ROLLOVER_IDENTITY_INVALID")
    return f"{PREFIX}{sequence:06d}-{revision[:12]}.conf"


def predecessor_name_valid(name, sequence, revision):
    return name == LEGACY or name == drop_name(sequence, revision)


def trusted_parents(path):
    for parent in reversed(path.parents):
        s = os.lstat(parent)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
             and not s.st_mode & 0o022, "V3_ROLLOVER_PARENT_UNTRUSTED")


def load_alignment():
    trusted_parents(CURRENT)
    s = os.lstat(CURRENT)
    need(stat.S_ISLNK(s.st_mode) and s.st_uid == 0
         and re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}", os.readlink(CURRENT)),
         "V3_ROLLOVER_CURRENT_UNTRUSTED")
    source = CURRENT.resolve(strict=True)
    need(source.parent == RELEASES
         and Path(__file__).absolute() ==
         source / "scripts/production/owner_rollover_elite_v3_supervisors.py",
         "V3_ROLLOVER_EXACT_SIGNED_SOURCE_REQUIRED")
    file = source / ALIGN
    trusted_parents(file)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
             and not s.st_mode & 0o022 and 0 < s.st_size <= 100000,
             "V3_ROLLOVER_ALIGNMENT_UNTRUSTED")
        raw = bytearray()
        while len(raw) < s.st_size:
            chunk = os.read(fd, s.st_size - len(raw))
            need(bool(chunk), "V3_ROLLOVER_ALIGNMENT_TRUNCATED")
            raw.extend(chunk)
        t = os.fstat(fd)
        need((s.st_dev, s.st_ino, s.st_size, s.st_ctime_ns, s.st_mtime_ns)
             == (t.st_dev, t.st_ino, t.st_size, t.st_ctime_ns, t.st_mtime_ns),
             "V3_ROLLOVER_ALIGNMENT_RACED")
    finally:
        os.close(fd)
    raw = bytes(raw)
    need(hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
         == ALIGN_BLOB, "V3_ROLLOVER_ALIGNMENT_PIN_MISMATCH")
    m = types.ModuleType("pinned_alignment")
    m.__file__ = str(file)
    exec(compile(raw, str(file), "exec"), m.__dict__)
    return m


def lock_existing():
    trusted_parents(LOCK)
    fd = os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
             and stat.S_IMODE(s.st_mode) == 0o600,
             "V3_ROLLOVER_LOCK_UNTRUSTED")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        t = os.lstat(LOCK)
        need((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino),
             "V3_ROLLOVER_LOCK_REPLACED")
        return fd
    except BaseException:
        os.close(fd)
        raise


def signed_archive_identity(m, current, source, revision):
    # Reuse the exact pinned historical verifier. Verify the predecessor too;
    # an immutable-looking directory or an old config is not signing proof.
    file = current / m.HELPER_RELATIVE
    raw = m.root_read(file)
    need(m.git_blob(raw) == m.HELPER_BLOB, "V3_ROLLOVER_VERIFIER_PIN_MISMATCH")
    h = types.ModuleType("pinned_archive_verifier")
    h.__file__ = str(file)
    exec(compile(raw, str(file), "exec"), h.__dict__)
    location = h.STATIC / revision
    manifest = h.root_file(location / "release-manifest.json", 65536)
    sig = h.root_file(location / "release-manifest.sig", 4096)
    d, stem, archive_name = h.manifest_identity(manifest, revision)
    h.verify_signature(manifest, sig)
    archive = h.root_file(location / archive_name, 300_000_000)
    need(len(archive) == d["bytes"]
         and hashlib.sha256(archive).hexdigest() == d["sha256"]
         and source == RELEASES / f'{d["version"]}-{revision[:12]}',
         "V3_ROLLOVER_ARCHIVE_IDENTITY_MISMATCH")
    h.verify_archive_tree(source, archive, stem)
    return d["sequence"]


def marker_revision(m, source):
    marker = json.loads(m.root_read(source / ".codebridge-release.json", 4096))
    revision = marker.get("revision") if type(marker) is dict else None
    need(type(revision) is str and re.fullmatch(r"[a-f0-9]{40}", revision)
         and source.name == "0.3.2-" + revision[:12],
         "V3_ROLLOVER_MARKER_INVALID")
    return revision


def snapshot(m):
    rows = [m.show(service) for _, service, _, _ in m.UNITS]
    sources = [row["WorkingDirectory"] for row in rows]
    need(len(set(sources)) == 1 and m.OLD.fullmatch(sources[0]),
         "V3_ROLLOVER_MIXED_BINDINGS")
    source = Path(sources[0])
    last = [Path(row["DropInPaths"].split()[-1]).name
            if row["DropInPaths"].split() else "" for row in rows]
    need(last[0] == last[1], "V3_ROLLOVER_MIXED_DROPINS")
    return source, last[0]


def run(argv):
    need(argv in ([], ["--apply", CONFIRM]), "V3_ROLLOVER_EXPLICIT_ARGUMENTS_REQUIRED")
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_ROLLOVER_OWNER_HOST_REQUIRED")
    fd = lock_existing()
    try:
        m = load_alignment()
        current, revision = m.attest_signed_source()
        state = json.loads(m.root_read(m.STATE, 16384, private=True))
        release = state.get("release", {})
        sequence = signed_archive_identity(m, current, current, revision)
        need(state.get("phase") == "live" and release.get("revision") == revision
             and release.get("sequence") == sequence,
             "V3_ROLLOVER_STATE_MISMATCH")
        new_name = drop_name(sequence, revision)
        previous, old_name = snapshot(m)
        old_rev = marker_revision(m, previous)
        old_seq = (sequence if previous == current else
                   signed_archive_identity(m, current, previous, old_rev))
        need(predecessor_name_valid(old_name, old_seq, old_rev),
             "V3_ROLLOVER_PREDECESSOR_NOT_MANAGED")
        m.DROP = old_name
        prior = {role: m.unit_verify(role, service, sock, users, previous, True)
                 for role, service, sock, users in m.UNITS}
        if previous == current:
            m.preflight(aligned=True, expected_revision=revision)
            print("V3_ROLLOVER=ALREADY_ALIGNED_CONFIG_ONLY")
            return 0
        need(old_seq < sequence and old_name < new_name,
             "V3_ROLLOVER_SEQUENCE_NOT_ADVANCING")
        need(all(row["unit"]["ActiveState"] == "inactive"
                 and row["unit"]["MainPID"] == "0" for row in prior.values()),
             "V3_ROLLOVER_SUPERVISOR_BUSY")
        m.DROP = new_name
        before = m.preflight(expected_revision=revision)
        m.unchanged(prior, before)
        need(all(before[role]["unit"]["WorkingDirectory"] == str(previous)
                 for role in before), "V3_ROLLOVER_PREDECESSOR_CHANGED")
        print("V3_ROLLOVER_PREVIOUS_SIGNED_SEQUENCE=" + str(old_seq))
        print("V3_ROLLOVER_TARGET_SIGNED_SEQUENCE=" + str(sequence))
        if not argv:
            print("V3_ROLLOVER=READY_READONLY_NO_CHANGES")
            return 0
        # The pinned implementation checks exact source, policy and process
        # state again, creates only absent drop-ins, and rolls back its own
        # known bytes on failure. Existing bindings are never deleted.
        # A killed process may leave a mixed state; subsequent calls refuse it.
        return m.main(["--apply", m.CONFIRM])
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        raise SystemExit(run(sys.argv[1:]))
    except Exception as error:
        code = str(error)
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{3,100}", code):
            code = "V3_ROLLOVER_INSPECTION_UNVERIFIED"
        print("V3_ROLLOVER_BLOCKER=" + code)
        raise SystemExit(2) from None
