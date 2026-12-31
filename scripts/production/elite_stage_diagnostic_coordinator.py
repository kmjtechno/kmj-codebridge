#!/usr/bin/env python3
"""SOURCE ONLY. Fixed ELITE isolated staging diagnostic; no approval or live action."""
from __future__ import annotations

import grp
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import subprocess
import sys
import tempfile

ROOT = Path("/opt/kmj-main-platform-stage-diagnostic")
PRE = Path("/opt/kmj-main-platform-recovery-refresh")
STAGE = "190b39900034a92b2a0137bba5a7d1fb455bc463"
CANDIDATE = "412ac8d998c94789cf27a719e7b7cbdffbfb92cc"
BACKUP_DIGEST = "bfc24040a2ab2b36c658d6fa5a2afced282a679aae55ea58c5d8a265f9f42022"
BACKUP = Path("/var/backups/kmj-platform/stage-db-rehearsal-412ac8d998c9")
RELEASES = Path("/home/kmjstage/releases")
SITE = Path("/home/kmjstage/htdocs/staging.kmjtechno.com")
LIVE = Path("/home/kmjprod/current")
LIVE_TARGET = Path("/home/kmjprod/releases/platform-412ac8d998c9")
SEALS = Path("/etc/kmj-codebridge")
RUNNER = "rehearse-app-http-db-rollback-20261029.py"
WRAPPER = "elite_stage_diagnostic_isolated_runner.py"
LAUNCHER = "elite-preapproval-disposable-rehearsal.py"
PRE_HELPER = "elite_recovery_receipt_refresh.py"
PINS = {
    RUNNER: "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
    WRAPPER: "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    LAUNCHER: "c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726",
    PRE_HELPER: "9e583ebe7aea8ee6497a4945dea5120f8408b00a77b2be656032a0b429318f19",
}
STAGE_RUNNER = Path("/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh")
STAGE_RUNNER_BLOB = "2fa8ef2631f48b4fd902e644cd2f7948615ffc55"
ALLOW = Path("/run/kmj-stage-storage-bind-412ac8d998c9/allow-legacy-start")
UNITS = ("kmj-stage-54eb663e-fpm.service", "kmj-stage-5dd98153-fpm.service")
GUARD = b"[Unit]\nConditionPathExists=/run/kmj-stage-storage-bind-412ac8d998c9/allow-legacy-start\n"
HEX = re.compile(r"[a-f0-9]{64}\Z")
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/nonexistent", "LANG": "C"}
MAX_BACKUP = 4 * 1024**3


def need(ok, code):
    if not ok:
        raise ValueError(code)


def stamp(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode,
            s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def root_dir(path):
    for p in (path, *path.parents):
        s = p.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o7022,
             "UNTRUSTED_DIRECTORY")


def root_open(path, limit, private=False):
    root_dir(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    stream = os.fdopen(fd, "rb")
    try:
        s = os.fstat(stream.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
             and not s.st_mode & 0o7022 and (not private or not s.st_mode & 0o077)
             and 0 < s.st_size <= limit and stamp(path.lstat()) == stamp(s), "UNTRUSTED_FILE")
    except Exception:
        stream.close()
        raise
    return stream, s


def unchanged(path, stream, original):
    need(stamp(original) == stamp(os.fstat(stream.fileno())) == stamp(path.lstat()),
         "FILE_DRIFT")


def root_bytes(path, limit=65536, private=False):
    stream, original = root_open(path, limit, private)
    with stream:
        raw = stream.read(limit + 1)
        need(len(raw) == original.st_size, "FILE_SIZE_DRIFT")
        unchanged(path, stream, original)
        return raw


def pinned(path):
    raw = root_bytes(path)
    need(hashlib.sha256(raw).hexdigest() == PINS[path.name], "CLOSURE_PIN")
    return raw


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


def parse_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, "DUPLICATE_JSON_KEY")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def binding(raw):
    obj = parse_json(raw)
    need(isinstance(obj, dict) and set(obj) == {"schema", "stageSeal", "candidateSeal"}
         and obj["schema"] == "kmj.elite.stage-diagnostic-binding.v1"
         and all(isinstance(obj[k], str) and HEX.fullmatch(obj[k])
                 for k in ("stageSeal", "candidateSeal")), "BINDING")
    return obj


def manifest(raw):
    obj = parse_json(raw)
    need(isinstance(obj, dict) and obj.get("stageSha") == STAGE
         and obj.get("candidateSha") == CANDIDATE and obj.get("backupSha256") == BACKUP_DIGEST
         and type(obj.get("baselineMigrations")) is int and obj["baselineMigrations"] == 77
         and type(obj.get("pendingMigrations")) is int and obj["pendingMigrations"] == 11,
         "BACKUP_MANIFEST")
    return obj


def fixed(argv, timeout=30):
    result = subprocess.run(argv, cwd="/", env=ENV, capture_output=True, timeout=timeout,
                            check=True)
    need(len(result.stdout) <= 65536, "COMMAND_OUTPUT_BOUND")
    return result.stdout.decode("ascii", "strict").strip()


def stage_guard():
    root_dir(ALLOW.parent)
    try:
        ALLOW.lstat()
    except FileNotFoundError:
        pass
    else:
        raise ValueError("LEGACY_RESTART_ALLOWED")
    for unit in UNITS:
        guard = Path("/run/systemd/system") / (unit + ".d") / "90-kmj-stage-storage-quiescence.conf"
        need(root_bytes(guard, 4096) == GUARD, "RESTART_GUARD")
        need(fixed(["/usr/bin/systemctl", "show", "--property=ActiveState", "--value", unit])
             == "inactive", "STAGE_UNIT_ACTIVE")
        paths = fixed(["/usr/bin/systemctl", "show", "--property=DropInPaths", "--value", unit])
        need(str(guard) in paths.split(), "RESTART_GUARD_NOT_LOADED")
    uid = pwd.getpwnam("kmjstage").pw_uid
    need(uid != 0, "STAGE_UID")
    for p in Path("/proc").iterdir():
        if not p.name.isdecimal():
            continue
        try:
            text = (p / "status").read_text(encoding="ascii", errors="strict")
        except (FileNotFoundError, ProcessLookupError):
            continue
        row = re.search(r"^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$", text, re.M)
        need(row is not None and uid not in {int(v) for v in row.groups()}, "STAGE_WRITER_NOT_QUIESCED")


def scope(identity, raw):
    need(root_bytes(ROOT / "identity.json", 4096, True) == raw, "BINDING_DRIFT")
    stage_guard()
    apps = tuple(RELEASES / sha / "apps/platform" for sha in (STAGE, CANDIDATE))
    need(LIVE.is_symlink() and LIVE.resolve(strict=True) == LIVE_TARGET
         and SITE.is_symlink() and SITE.resolve(strict=True) == apps[0], "POINTER_DRIFT")
    runner = root_bytes(STAGE_RUNNER, 100000)
    need(hashlib.sha1(b"blob " + str(len(runner)).encode() + b"\0" + runner).hexdigest()
         == STAGE_RUNNER_BLOB, "STAGE_RUNNER_PIN")
    code = re.search(rb"<<'DIGEST_PY'\n(.*?)\nDIGEST_PY\n", runner, re.S)
    need(code is not None, "SEAL_PROGRAM")
    for sha, app, key in zip((STAGE, CANDIDATE), apps, ("stageSeal", "candidateSeal")):
        root_dir(app)
        need(app.resolve(strict=True) == app, "APP_SCOPE")
        seal = root_bytes(SEALS / ("main-platform-staging-seal-" + sha + ".sha256"), 65)
        need(seal in (identity[key].encode(), identity[key].encode() + b"\n"), "SEAL_BINDING")
        need(fixed(["/usr/bin/python3", "-I", "-B", "-c", code.group(1).decode("ascii"),
                    str(app)], 300) == "OK " + identity[key], "CODE_SEAL_DRIFT")
    need(LIVE.resolve(strict=True) == LIVE_TARGET and SITE.resolve(strict=True) == apps[0],
         "POINTER_DRIFT")
    return apps


def backup_digest(destination=None):
    raw = root_bytes(BACKUP / "manifest.json", 4096, True)
    manifest(raw)
    path = BACKUP / "database.dump"
    stream, original = root_open(path, MAX_BACKUP, True)
    with stream:
        h = hashlib.sha256()
        count = 0
        if destination is not None:
            out = destination.open("xb")
        else:
            out = None
        try:
            while data := stream.read(1024 * 1024):
                need(count != 0 or data.startswith(b"PGDMP"), "BACKUP_FORMAT")
                count += len(data)
                need(count <= original.st_size, "BACKUP_GROWTH")
                h.update(data)
                if out:
                    out.write(data)
            need(count == original.st_size and h.hexdigest() == BACKUP_DIGEST, "BACKUP_DIGEST")
            unchanged(path, stream, original)
            need(root_bytes(BACKUP / "manifest.json", 4096, True) == raw, "MANIFEST_DRIFT")
        finally:
            if out:
                out.close()
    return raw


def safe_result(output):
    """Never return arbitrary sandbox output or claim all 11 migrations were rehearsed."""
    need(isinstance(output, bytes) and len(output) <= 16384, "DIAGNOSTIC_OUTPUT_BOUND")
    text = output.decode("ascii", "replace")
    lines = text.splitlines()
    allowed = {"RELEASE_SCOPED_LARAVEL_CACHE=ENABLED", "PREAPPROVAL_PG18_BACKUP_RESTORE=PASS",
               "PREVIOUS_MIGRATE=PASS", "CANDIDATE_MIGRATE=PASS", "CANDIDATE_MIGRATE=FAIL",
               "FAILURE_CATEGORY=MISSING_CLASS", "FAILURE_CATEGORY=UNCLASSIFIED",
               "SCHEMA_CHANGE_ADDITIVE_ONLY=PASS", "CODE_ROLLBACK_ON_MIGRATED_SCHEMA=PASS",
               "SCHEMA_ROLLBACK_RESTORES_BASELINE_EXACTLY=PASS",
               "SCHEMA_REAPPLY_MATCHES_FORWARD_EXACTLY=PASS",
               "APP_HTTP_DB_ROLLBACK_REHEARSAL=PASS", "APP_HTTP_DB_ROLLBACK_REHEARSAL=FAIL",
               "PREAPPROVAL_ISOLATED_DB_AND_CODE_ROLLBACK=PASS"}
    result = [line for line in lines if line in allowed
              or re.fullmatch(r"(?:NEW_MIGRATIONS=[0-9]{1,3}|MISSING_CLASS=[A-Za-z_][A-Za-z0-9_\\]{0,159})", line)]
    return tuple(dict.fromkeys(result))


def coordinate(deps):
    """Synthetic-testable drift contract; failure never authorizes any action."""
    first = deps.scope()
    witness = deps.backup()
    need(deps.scope() == first, "SCOPE_DRIFT")
    result = deps.run(first, witness)
    need(deps.scope() == first and deps.backup() == witness, "FINAL_DRIFT")
    return result


def main():
    try:
        need(len(sys.argv) == 1 and os.geteuid() == 0
             and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
        os.umask(0o077)
        root_dir(ROOT)
        need(stat.S_IMODE(ROOT.lstat().st_mode) == 0o700, "PROFILE_PRIVATE")
        raw = root_bytes(ROOT / "identity.json", 4096, True)
        identity = binding(raw)
        pre_path = PRE / PRE_HELPER
        pinned(pre_path)
        pre = module("fixed_preactivation", pre_path)
        pre.verify_closure()
        launcher_raw, wrapper, original = (pinned(ROOT / name) for name in (LAUNCHER, WRAPPER, RUNNER))
        launcher = module("fixed_launcher", ROOT / LAUNCHER)
        from types import SimpleNamespace

        def run(apps, expected_manifest):
            with tempfile.TemporaryDirectory(prefix="kmj-stage-diagnostic-", dir="/var/lib") as temp:
                copied = Path(temp) / "database.dump"
                need(backup_digest(copied) == expected_manifest, "MANIFEST_DRIFT")
                with tempfile.TemporaryDirectory(prefix=launcher.WORK_PREFIX, dir="/var/lib") as scratch:
                    work = Path(scratch)
                    launcher.copy_trees(work, apps)
                    # The existing sandbox invokes this fixed basename. It runs the additive
                    # wrapper, whose independent original-runner pin remains unchanged.
                    (work / RUNNER).write_bytes(wrapper)
                    (work / "runner-original.py").write_bytes(original)
                    (work / "launcher.py").write_bytes(launcher_raw)
                    gid = grp.getgrnam("kmjstage").gr_gid
                    for path in (work, work / "previous", work / "candidate",
                                 work / RUNNER, work / "runner-original.py", work / "launcher.py"):
                        os.chown(path, 0, gid)
                        path.chmod(0o750 if path.is_dir() else 0o640)
                    need(scope(identity, raw) == apps, "SCOPE_DRIFT")
                    with copied.open("rb") as input_stream:
                        result = subprocess.run(
                            launcher.sandbox_argv(work, CANDIDATE, os.stat("/proc/self/ns/net").st_ino),
                            stdin=input_stream, cwd="/", env=ENV, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=3600, check=False)
                    markers = safe_result(result.stdout)
                    if result.returncode == 0:
                        need(all(marker in markers for marker in (
                            "RELEASE_SCOPED_LARAVEL_CACHE=ENABLED",
                            "PREAPPROVAL_PG18_BACKUP_RESTORE=PASS",
                            "APP_HTTP_DB_ROLLBACK_REHEARSAL=PASS",
                            "PREAPPROVAL_ISOLATED_DB_AND_CODE_ROLLBACK=PASS")), "SUCCESS_MARKERS_MISSING")
                    return result.returncode, markers

        with pre.release_locks():
            code, markers = coordinate(SimpleNamespace(
                scope=lambda: scope(identity, raw), backup=backup_digest, run=run))
        for marker in markers:
            print(marker)
        # Even PASS is a limited diagnostic (original runner migrates previous first).
        print("ALL_11_MIGRATIONS_REHEARSED=NOT_VERIFIED")
        print("RELEASE_RECEIPT_WRITTEN=NO APPROVAL_MUTATION=NONE LIVE_STAGE_POINTER_MUTATION=NONE")
        print("KMJ_FIXED_STAGE_DIAGNOSTIC=" + ("PASS" if code == 0 else "BLOCKED"))
        return 0 if code == 0 else 2
    except Exception:
        print("KMJ_FIXED_STAGE_DIAGNOSTIC=BLOCKED")
        print("RELEASE_RECEIPT_WRITTEN=NO APPROVAL_MUTATION=NONE LIVE_STAGE_POINTER_MUTATION=NONE")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
