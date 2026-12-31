#!/usr/bin/env python3
"""One-time owner enrollment of the exact fixed ELITE diagnostic, never start it.

Dry-run by default. Only the current independently signed release can supply
the installer and closure. No network, release approval, activation, migration,
arbitrary command, or caller-selected target is supported. The explicit
upgrade mode exchanges only the exact prior diagnostic closure, keeping it
archived, without starting or changing the service.
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import io
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tarfile
from types import ModuleType

BASE = Path("/opt/kmj-codebridge-stable/releases")
CURRENT = BASE.parent / "current"
REL = "scripts/production/"
SELF = REL + "owner_install_elite_stage_diagnostic.py"
VERIFIER = REL + "owner_install_elite_dev_supervisor.py"
VERIFIER_PIN = "c94deae246956f5546d1d1846f378cea5a10fef73dccd6d88e6ca4204dd5dd4e"
PROFILE = Path("/opt/kmj-main-platform-stage-diagnostic")
UNIT_NAME = "kmj-main-platform-stage-diagnostic.service"
UNIT = Path("/etc/systemd/system") / UNIT_NAME
PRE = Path("/opt/kmj-main-platform-recovery-refresh")
CONFIRM = "OWNER_ENROLL_FIXED_ELITE_STAGE_DIAGNOSTIC"
UPGRADE_CONFIRM = "OWNER_UPGRADE_FIXED_ELITE_STAGE_DIAGNOSTIC"
ARCHIVE = PROFILE.with_name(PROFILE.name + "-v1-archive")
PINS = {
    "elite_stage_diagnostic_coordinator.py": "93e640d6c33291845e879b02bbfc35cbd7354473226ed57c9bf9db61fc595b4f",
    "elite_stage_diagnostic_isolated_runner.py": "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    "elite_stage_exact_11_rehearsal.py": "32e0b62071f56fe1e7bf93ec6d31b9bec59897f69a0ed1dcfdf586c6459bd7b8",
    "elite-preapproval-disposable-rehearsal.py": "c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726",
    "rehearse-app-http-db-rollback-20261029.py": "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
}
PREVIOUS_PINS = {
    "elite_stage_diagnostic_coordinator.py": "04479e10f9d4aab54badb06ab27b42f77e7dcf5b919e7f9957367935a2c6aca5",
    "elite_stage_exact_11_rehearsal.py": "08ca13365d6f95db80b2b148bb9f079f1b2c6f3742048992bfe3f1da47f012cc",
}
RUNNER = "rehearse-app-http-db-rollback-20261029.py"
COORDINATOR = "elite_stage_diagnostic_coordinator.py"
UNIT_PIN = "b6987300ca96dcbd68ef34663cd86af2cdb16d62605a743e019038eec18ba9ff"
PRE_NAME = "elite_recovery_receipt_refresh.py"
PRE_PIN = "9e583ebe7aea8ee6497a4945dea5120f8408b00a77b2be656032a0b429318f19"
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/nonexistent", "LANG": "C"}


def need(ok, code):
    if not ok:
        raise ValueError(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def stamp(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, s.st_nlink,
            s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def root_dir(path):
    for p in (path, *path.parents):
        s = p.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and s.st_gid == 0
             and not s.st_mode & 0o7022, "UNTRUSTED_DIRECTORY")


def root_bytes(path, limit=65536):
    root_dir(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as stream:
        s = os.fstat(stream.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_gid == 0
             and s.st_nlink == 1 and not s.st_mode & 0o7022
             and 0 < s.st_size <= limit, "UNTRUSTED_FILE")
        raw = stream.read(limit + 1)
        need(len(raw) == s.st_size and stamp(s) == stamp(os.fstat(stream.fileno()))
             == stamp(path.lstat()), "FILE_DRIFT")
        return raw


def pinned(path, digest):
    raw = root_bytes(path)
    need(sha(raw) == digest, "SOURCE_PIN_MISMATCH")
    return raw


def load_module(name, path, raw):
    mod = ModuleType(name)
    mod.__file__ = str(path)
    exec(compile(raw, str(path), "exec"), mod.__dict__)
    return mod


def args(argv):
    p = argparse.ArgumentParser(allow_abbrev=False)
    p.add_argument("--revision", required=True)
    p.add_argument("--apply", action="store_true")
    p.add_argument("--upgrade", action="store_true")
    p.add_argument("--confirm")
    a = p.parse_args(argv)
    need(re.fullmatch(r"[a-f0-9]{40}", a.revision) is not None, "EXACT_REVISION_REQUIRED")
    expected = UPGRADE_CONFIRM if a.upgrade else CONFIRM
    need((a.apply and a.confirm == expected) or (not a.apply and a.confirm is None),
         "OWNER_CONFIRMATION_REQUIRED")
    return a


def signed_members(verifier, revision, source, names):
    """Require membership in the signed archive, not merely root-owned extras."""
    location = verifier.STATIC / revision
    manifest = verifier.root_file(location / "release-manifest.json", 65536)
    signature = verifier.root_file(location / "release-manifest.sig", 4096)
    d, stem, archive_name = verifier.manifest_identity(manifest, revision)
    verifier.verify_signature(manifest, signature)
    archive = verifier.root_file(location / archive_name, 300_000_000)
    need(len(archive) == d["bytes"] and sha(archive) == d["sha256"], "ARCHIVE_DIGEST")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        for name in names:
            entries = [m for m in tar.getmembers() if m.name == stem + "/" + name]
            need(len(entries) == 1 and entries[0].isfile()
                 and 0 < entries[0].size <= 65536, "SIGNED_MEMBER_REQUIRED")
            stream = tar.extractfile(entries[0])
            need(stream is not None, "SIGNED_MEMBER_REQUIRED")
            with stream:
                need(stream.read(65537) == root_bytes(source / name), "SIGNED_MEMBER_DRIFT")


def admit(revision):
    need(os.geteuid() == 0 and os.getegid() == 0
         and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
    root_dir(BASE)
    need(CURRENT.is_symlink() and CURRENT.lstat().st_uid == 0, "CURRENT_UNTRUSTED")
    source = CURRENT.resolve(strict=True)
    need(source.parent == BASE and re.fullmatch(r"\d+\.\d+\.\d+-" + revision[:12],
                                               source.name) is not None
         and Path(__file__).absolute() == source / SELF, "SIGNED_SOURCE_SCOPE")
    verifier_path = source / VERIFIER
    verifier = load_module("fixed_verifier", verifier_path, pinned(verifier_path, VERIFIER_PIN))
    verified, _ = verifier.signed_source(revision)
    need(verified == source, "SIGNED_SOURCE_SCOPE")
    signed_members(verifier, revision, source, [SELF, VERIFIER, REL + UNIT_NAME,
                    *(REL + n for n in PINS if n != RUNNER)])
    return source


def fixed_systemctl(*argv):
    r = subprocess.run(["/usr/bin/systemctl", *argv], cwd="/", env=ENV,
                       capture_output=True, timeout=30, check=True)
    need(len(r.stdout) <= 4096, "SYSTEMCTL_OUTPUT")
    return r.stdout.decode("ascii", "strict").strip()


def identity_bytes(stage, candidate):
    need(all(isinstance(s, str) and re.fullmatch(r"[a-f0-9]{64}", s)
             for s in (stage, candidate)), "SEAL_FORMAT")
    return json.dumps({"schema": "kmj.elite.stage-diagnostic-binding.v1",
                       "stageSeal": stage, "candidateSeal": candidate},
                      sort_keys=True, separators=(",", ":")).encode() + b"\n"


def read_seal(path):
    raw = root_bytes(path, 65)
    need(re.fullmatch(rb"[a-f0-9]{64}\n?", raw) is not None, "SEAL_FORMAT")
    return raw.strip().decode("ascii")


def preflight(diag, upgrade=False):
    """Validate exact live/stage pointers, restart guards, seals and old backup."""
    root_dir(PROFILE.parent)
    root_dir(UNIT.parent)
    if not upgrade:
        need(not os.path.lexists(PROFILE) and not os.path.lexists(UNIT), "ENROLLMENT_EXISTS")
        need(fixed_systemctl("show", "--property=LoadState", "--value", UNIT_NAME)
             == "not-found", "UNIT_COLLISION")
    diag.stage_guard()
    need(diag.LIVE.is_symlink() and diag.LIVE.resolve(strict=True) == diag.LIVE_TARGET
         and diag.SITE.is_symlink(), "POINTER_DRIFT")
    apps = tuple(diag.RELEASES / s / "apps/platform" for s in (diag.STAGE, diag.CANDIDATE))
    need(diag.SITE.resolve(strict=True) == apps[0], "POINTER_DRIFT")
    runner = diag.root_bytes(diag.STAGE_RUNNER, 100000)
    need(hashlib.sha1(b"blob " + str(len(runner)).encode() + b"\0" + runner).hexdigest()
         == diag.STAGE_RUNNER_BLOB, "STAGE_RUNNER_PIN")
    code = re.search(rb"<<'DIGEST_PY'\n(.*?)\nDIGEST_PY\n", runner, re.S)
    need(code is not None, "SEAL_PROGRAM")
    seals = []
    for revision, app in zip((diag.STAGE, diag.CANDIDATE), apps):
        diag.root_dir(app)
        need(app.resolve(strict=True) == app, "APP_SCOPE")
        seal = read_seal(diag.SEALS / ("main-platform-staging-seal-" + revision + ".sha256"))
        need(diag.fixed(["/usr/bin/python3", "-I", "-B", "-c",
                         code.group(1).decode("ascii"), str(app)], 300) == "OK " + seal,
             "CODE_SEAL_DRIFT")
        seals.append(seal)
    raw = identity_bytes(*seals)
    witness = diag.backup_digest()
    return raw, witness


def write_exclusive(path, raw, mode):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    s = os.fstat(fd)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
            saved = os.fstat(stream.fileno())
        need(stamp(saved) == stamp(path.lstat()), "ENROLLMENT_FILE_DRIFT")
        return stamp(saved)
    except Exception:
        current = path.lstat()
        if (s.st_dev, s.st_ino) == (current.st_dev, current.st_ino):
            path.unlink()
        raise


def publish_profile(profile, unit, files, raw_unit, validate, reload_units, verify_unit):
    """No overwrite; rollback applies solely to files created by this invocation."""
    created = []
    mkdir = False
    reload_attempted = False
    try:
        profile.mkdir(mode=0o700)
        mkdir = True
        for name, raw in files.items():
            need(Path(name).name == name and name not in ("", ".", ".."), "FILE_SCOPE")
            path = profile / name
            created.append((path, write_exclusive(path, raw, 0o600)))
        validate()
        created.append((unit, write_exclusive(unit, raw_unit, 0o644)))
        reload_attempted = True
        reload_units()
        verify_unit()
    except Exception:
        try:
            for path, original in reversed(created):
                need(stamp(path.lstat()) == original, "CLEANUP_DRIFT")
                path.unlink()
            if mkdir:
                profile.rmdir()
            if reload_attempted:
                reload_units()
        except Exception:
            raise ValueError("ENROLLMENT_CLEANUP_REVIEW_REQUIRED") from None
        raise


def upgrade_unit_idle():
    observed = fixed_systemctl("show", UNIT_NAME, "--no-pager", "--property=LoadState",
                              "--property=FragmentPath", "--property=ActiveState",
                              "--property=NeedDaemonReload", "--property=DropInPaths")
    rows = dict(row.split("=", 1) for row in observed.splitlines() if "=" in row)
    need(rows.get("ActiveState") in ("inactive", "failed"), "UNIT_NOT_IDLE")
    need({k: v for k, v in rows.items() if k != "ActiveState"} ==
         {"LoadState": "loaded", "FragmentPath": str(UNIT),
          "NeedDaemonReload": "no", "DropInPaths": ""}, "UNIT_READBACK")
    pinned(UNIT, UNIT_PIN)


def check_profile(profile, pins, identity):
    root_dir(profile)
    need(stat.S_IMODE(profile.lstat().st_mode) == 0o700, "PROFILE_PRIVATE")
    need({p.name for p in profile.iterdir()} == set(pins) | {"identity.json"},
         "PROFILE_CONTENTS")
    for name, digest in pins.items():
        path = profile / name
        need(stat.S_IMODE(path.lstat().st_mode) == 0o600, "PROFILE_PRIVATE")
        pinned(path, digest)
    path = profile / "identity.json"
    need(stat.S_IMODE(path.lstat().st_mode) == 0o600
         and root_bytes(path, 4096) == identity, "BINDING_DRIFT")


def exchange_dirs(left, right):
    # Linux same-filesystem atomic directory exchange; no missing/mixed profile
    # window. An unsupported kernel/filesystem must fail without any fallback.
    libc = ctypes.CDLL(None, use_errno=True)
    exchange = libc.renameat2
    exchange.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int,
                         ctypes.c_char_p, ctypes.c_uint)
    exchange.restype = ctypes.c_int
    if exchange(-100, os.fsencode(left), -100, os.fsencode(right), 2) != 0:
        raise OSError(ctypes.get_errno(), "ATOMIC_PROFILE_EXCHANGE")


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_upgrade(profile, archive, files, before, after, rollback_guard,
                    exchange=exchange_dirs):
    """Exchange verified v1 with signed replacement, retaining the exact v1."""
    need(not os.path.lexists(archive), "UPGRADE_ARCHIVE_EXISTS")
    before()
    archive.mkdir(mode=0o700)
    created = []
    exchanged = False
    try:
        for name, raw in files.items():
            need(Path(name).name == name and name not in ("", ".", ".."), "FILE_SCOPE")
            path = archive / name
            created.append((path, write_exclusive(path, raw, 0o600)))
        sync_directory(archive)
        before()
        exchange(profile, archive)
        exchanged = True
        sync_directory(profile.parent)
        after()
    except Exception:
        if exchanged:
            # Only exchange back if the freshly staged files still match.
            try:
                for path, saved in created:
                    current = profile / path.name
                    need(stamp(current.lstat()) == saved, "UPGRADE_DRIFT")
                rollback_guard()
                exchange(profile, archive)
                sync_directory(profile.parent)
            except Exception:
                raise ValueError("UPGRADE_RECOVERY_REVIEW_REQUIRED") from None
        # If exchange itself had an ambiguous result, do not remove anything.
        try:
            for path, saved in reversed(created):
                need(stamp(path.lstat()) == saved, "UPGRADE_DRIFT")
                path.unlink()
            archive.rmdir()
        except Exception:
            raise ValueError("UPGRADE_RECOVERY_REVIEW_REQUIRED") from None
        raise


def verify_installed_unit():
    observed = fixed_systemctl("show", UNIT_NAME, "--no-pager", "--property=LoadState",
                              "--property=FragmentPath", "--property=ActiveState",
                              "--property=NeedDaemonReload", "--property=DropInPaths")
    rows = dict(row.split("=", 1) for row in observed.splitlines() if "=" in row)
    need(rows == {"LoadState": "loaded", "FragmentPath": str(UNIT),
                  "ActiveState": "inactive", "NeedDaemonReload": "no", "DropInPaths": ""},
         "UNIT_READBACK")


def main(argv=None):
    try:
        a = args(sys.argv[1:] if argv is None else argv)
        os.umask(0o077)
        source = admit(a.revision)
        files = {name: pinned((PRE if name == RUNNER else source / REL) / name, digest)
                 for name, digest in PINS.items()}
        raw_unit = pinned(source / REL / UNIT_NAME, UNIT_PIN)
        diag = load_module("fixed_diag", source / REL / COORDINATOR, files[COORDINATOR])
        pre_path = PRE / PRE_NAME
        pre = load_module("fixed_pre", pre_path, pinned(pre_path, PRE_PIN))
        pre.verify_closure()
        with pre.release_locks():
            raw, witness = preflight(diag, a.upgrade)
            need(CURRENT.resolve(strict=True) == source, "SIGNED_SOURCE_DRIFT")
            if a.upgrade:
                upgrade_unit_idle()
                old = dict(PINS, **PREVIOUS_PINS)
                if ARCHIVE.exists():
                    check_profile(PROFILE, PINS, raw)
                    check_profile(ARCHIVE, old, raw)
                    print("FIXED_STAGE_ENROLLMENT=UPGRADE_ALREADY_CURRENT")
                    return 0
                def before():
                    upgrade_unit_idle()
                    check_profile(PROFILE, old, raw)
                    diag.scope(diag.binding(raw), raw)
                    need(CURRENT.resolve(strict=True) == source
                         and diag.backup_digest() == witness, "SOURCE_OR_BACKUP_DRIFT")
                def after():
                    upgrade_unit_idle()
                    check_profile(PROFILE, PINS, raw)
                    check_profile(ARCHIVE, old, raw)
                    diag.scope(diag.binding(raw), raw)
                    need(CURRENT.resolve(strict=True) == source
                         and diag.backup_digest() == witness, "SOURCE_OR_BACKUP_DRIFT")
                before()
                if not a.apply:
                    print("FIXED_STAGE_ENROLLMENT=UPGRADE_DRY_RUN_PASS")
                    return 0
                files["identity.json"] = raw
                def rollback_guard():
                    upgrade_unit_idle()
                    check_profile(ARCHIVE, old, raw)
                publish_upgrade(PROFILE, ARCHIVE, files, before, after, rollback_guard)
                print("FIXED_STAGE_ENROLLMENT=UPGRADED_NOT_STARTED")
                print("MIGRATION_REHEARSAL=NOT_RUN PRODUCTION_MUTATION=NONE")
                return 0
            if not a.apply:
                print("FIXED_STAGE_ENROLLMENT=DRY_RUN_PASS")
                return 0
            files["identity.json"] = raw
            def validate():
                need(CURRENT.resolve(strict=True) == source, "SIGNED_SOURCE_DRIFT")
                diag.scope(diag.binding(raw), raw)
                need(diag.backup_digest() == witness, "BACKUP_DRIFT")
            publish_profile(PROFILE, UNIT, files, raw_unit, validate,
                            lambda: fixed_systemctl("daemon-reload"), verify_installed_unit)
        print("FIXED_STAGE_ENROLLMENT=INSTALLED_NOT_STARTED")
        print("MIGRATION_REHEARSAL=NOT_RUN PRODUCTION_MUTATION=NONE")
        return 0
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as exc:
        code = str(exc)
        print("FIXED_STAGE_ENROLLMENT=BLOCKED_" +
              (code if re.fullmatch(r"[A-Z0-9_]{3,80}", code) else type(exc).__name__))
        return 2
    except Exception:
        print("FIXED_STAGE_ENROLLMENT=BLOCKED_UNCLASSIFIED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
