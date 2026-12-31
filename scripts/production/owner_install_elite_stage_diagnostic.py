#!/usr/bin/env python3
"""One-time owner enrollment of the exact fixed ELITE diagnostic, never start it.

Dry-run by default. Only the current independently signed release can supply
the installer and closure. No network, release approval, activation, migration,
profile overwrite, arbitrary command, or caller-selected target is supported.
"""
from __future__ import annotations

import argparse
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
PINS = {
    "elite_stage_diagnostic_coordinator.py": "04479e10f9d4aab54badb06ab27b42f77e7dcf5b919e7f9957367935a2c6aca5",
    "elite_stage_diagnostic_isolated_runner.py": "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    "elite_stage_exact_11_rehearsal.py": "08ca13365d6f95db80b2b148bb9f079f1b2c6f3742048992bfe3f1da47f012cc",
    "elite-preapproval-disposable-rehearsal.py": "c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726",
    "rehearse-app-http-db-rollback-20261029.py": "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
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
    p.add_argument("--confirm")
    a = p.parse_args(argv)
    need(re.fullmatch(r"[a-f0-9]{40}", a.revision) is not None, "EXACT_REVISION_REQUIRED")
    need((a.apply and a.confirm == CONFIRM) or (not a.apply and a.confirm is None),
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


def preflight(diag):
    """Validate exact live/stage pointers, restart guards, seals and old backup."""
    root_dir(PROFILE.parent)
    root_dir(UNIT.parent)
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
            raw, witness = preflight(diag)
            need(CURRENT.resolve(strict=True) == source, "SIGNED_SOURCE_DRIFT")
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
