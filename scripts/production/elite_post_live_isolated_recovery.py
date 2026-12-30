#!/usr/bin/env python3
"""SOURCE ONLY: a post-live diagnostic, not a release or admission collector.

Reuse the reviewed private-network PG18 rehearsal and the byte-for-byte upload
restore. A separate owner-attested historical binding is mandatory; current
activation approval is deliberately not consulted. No receipt or pointer writes.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile

PROFILE = Path("/opt/kmj-main-platform-post-live-recovery")
BINDING = PROFILE / "identity.json"
PREACTIVATION = Path("/opt/kmj-main-platform-recovery-refresh")
PREACTIVATION_HELPER = "elite_recovery_receipt_refresh.py"
PREACTIVATION_PIN = "9e583ebe7aea8ee6497a4945dea5120f8408b00a77b2be656032a0b429318f19"
LAUNCHER = "elite-preapproval-disposable-rehearsal.py"
LAUNCHER_BLOB = "f6961cbcef90b5d79a219f6a8b85bf7d3742668d"
VERIFIER = "verify-elite-local-upload-restore-20261119.py"
SHA = re.compile(r"[a-f0-9]{40}\Z")
DIGEST = re.compile(r"[a-f0-9]{64}\Z")
STAGING = Path("/home/kmjstage/htdocs/staging.kmjtechno.com")
RELEASES = Path("/home/kmjprod/releases")
BACKUPS = Path("/var/backups/kmj-platform")
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C.UTF-8",
       "HOME": "/nonexistent"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def protected_directory(path):
    for parent in (path, *path.parents):
        s = parent.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
                and not s.st_mode & 0o7022, "PROTECTED_DIRECTORY")


def protected_bytes(path, limit, private=False):
    protected_directory(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0
                and before.st_nlink == 1 and not before.st_mode & 0o7022
                and (not private or stat.S_IMODE(before.st_mode) == 0o600)
                and 0 < before.st_size <= limit, "PROTECTED_FILE")
        raw = stream.read(limit + 1)
        stamp = lambda s: (s.st_dev, s.st_ino, s.st_uid, s.st_mode,
                           s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        require(len(raw) == before.st_size and stamp(before) ==
                stamp(os.fstat(stream.fileno())) == stamp(path.lstat()), "FILE_DRIFT")
        return raw


def binding(raw):
    def pairs(rows):
        result = {}
        for key, value in rows:
            require(key not in result, "DUPLICATE_BINDING")
            result[key] = value
        return result

    identity = json.loads(raw, object_pairs_hook=pairs)
    require(isinstance(identity, dict) and set(identity) ==
            {"schema", "liveSha", "predecessorSha", "backupSha256"}, "BINDING_SCHEMA")
    require(identity["schema"] == "kmj.elite.post-live-recovery-binding.v1"
            and all(isinstance(identity[k], str) and SHA.fullmatch(identity[k])
                    for k in ("liveSha", "predecessorSha"))
            and identity["liveSha"][:12] != identity["predecessorSha"][:12]
            and isinstance(identity["backupSha256"], str)
            and DIGEST.fullmatch(identity["backupSha256"]), "BINDING_IDENTITY")
    return identity


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def coordinate(identity, deps):
    """Fail closed on any live, historical witness, or staging identity drift."""
    live, previous = identity["liveSha"], identity["predecessorSha"]
    digest = identity["backupSha256"]
    observed = deps.scope(live, previous)

    def guard():
        require(deps.scope(live, previous) == observed, "POINTER_OR_TREE_DRIFT")
        require(deps.witness(live, previous) == digest, "BACKUP_BINDING_DRIFT")

    guard()
    deps.restore(live, previous, digest, guard)
    guard()


def main():
    try:
        require(len(sys.argv) == 1 and os.geteuid() == 0
                and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
        os.umask(0o077)
        protected_directory(PROFILE)
        require(stat.S_IMODE(PROFILE.lstat().st_mode) == 0o700, "PROFILE_PRIVATE")
        raw = protected_bytes(BINDING, 4096, private=True)
        identity = binding(raw)

        fixed = PREACTIVATION / PREACTIVATION_HELPER
        require(hashlib.sha256(protected_bytes(fixed, 65536)).hexdigest() ==
                PREACTIVATION_PIN, "PREACTIVATION_HELPER_PIN")
        pre = load_module("preactivation_recovery", fixed)
        pre.verify_closure()
        launcher_path = PROFILE / LAUNCHER
        launcher_bytes = protected_bytes(launcher_path, 65536)
        require(hashlib.sha1(b"blob " + str(len(launcher_bytes)).encode()
                             + b"\0" + launcher_bytes).hexdigest() ==
                LAUNCHER_BLOB, "LAUNCHER_PIN")
        launcher = load_module("post_live_launcher", launcher_path)
        sys.path.insert(0, str(PREACTIVATION))
        import main_platform_autopublish_gate as gate
        verify = load_module("post_live_upload_verifier", PREACTIVATION / VERIFIER)
        runner = launcher.pinned_runner(PREACTIVATION / launcher.RUNNER_NAME)

        def scope(live, previous):
            require(protected_bytes(BINDING, 4096, private=True) == raw,
                    "BINDING_DRIFT")
            require(gate.live_release() == "platform-" + live[:12]
                    and gate.candidate_sha(live) == live
                    and gate.candidate_sha(previous) == previous, "EXACT_RELEASE_SCOPE")
            require(STAGING.is_symlink(), "STAGING_POINTER_UNVERIFIED")
            return (gate.live_release(), STAGING.resolve(strict=True))

        def backup_paths(live):
            protected_directory(BACKUPS)
            stem = BACKUPS / ("pre-deploy-" + live[:12])
            return stem.with_suffix(".tar.gz"), stem.with_suffix(".json")

        def witness(live, previous):
            _, record = backup_paths(live)
            return verify.verify_witness(record, live, "platform-" + previous[:12], 0)

        def restore(live, previous, digest, guard):
            import grp
            archive, record = backup_paths(live)
            predecessor = "platform-" + previous[:12]
            # The existing verifier copies the protected archive, validates its
            # full digest and every member, restores uploads in private scratch.
            with tempfile.TemporaryDirectory(prefix="kmj-post-live-upload-",
                                             dir="/var/lib") as temp:
                scratch = Path(temp)
                verify.verify_archive(archive, record, live, predecessor, scratch, uid=0)
                copied = scratch / "original.tar.gz"
                require(launcher.file_digest(copied) == digest, "COPIED_BACKUP_DIGEST")
                guard()
                with tempfile.TemporaryDirectory(prefix=launcher.WORK_PREFIX,
                                                 dir="/var/lib") as workdir:
                    work = Path(workdir)
                    apps = tuple(RELEASES / name / "apps/platform" for name in
                                 (predecessor, "platform-" + live[:12]))
                    launcher.copy_trees(work, apps)
                    (work / launcher.RUNNER_NAME).write_bytes(runner)
                    (work / "launcher.py").write_bytes(launcher_bytes)
                    gid = grp.getgrnam("kmjstage").gr_gid
                    for p in (work / "previous", work / "candidate",
                              work / launcher.RUNNER_NAME, work / "launcher.py", work):
                        os.chown(p, 0, gid)
                        p.chmod(0o750 if p.is_dir() else 0o640)
                    guard()
                    tar = subprocess.Popen(
                        ["/usr/bin/tar", "-xOzf", str(copied), "database.dump"],
                        cwd="/", env=ENV, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                    try:
                        # Only the existing sandbox entry point is used; its
                        # preapproval root_run is intentionally never called.
                        result = subprocess.run(
                            launcher.sandbox_argv(work, live, os.stat("/proc/self/ns/net").st_ino),
                            stdin=tar.stdout, cwd="/", env=ENV, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=3600)
                    finally:
                        tar.stdout.close()
                        if tar.poll() is None:
                            tar.terminate()
                        tar_code = tar.wait(timeout=30)
                    require(result.returncode == 0 and tar_code == 0, "ISOLATED_RESTORE_FAILED")
                require(0 < archive.lstat().st_size <= verify.MAX_ARCHIVE
                        and launcher.file_digest(archive) == digest, "BACKUP_FINAL_DRIFT")
                guard()

        from types import SimpleNamespace
        with pre.release_locks():
            coordinate(identity, SimpleNamespace(scope=scope, witness=witness, restore=restore))
        print("KMJ_POST_LIVE_ISOLATED_RECOVERY_DIAGNOSTIC=PASS")
        print("RELEASE_RECEIPT_WRITTEN=NO APPROVAL_MUTATION=NONE ACTIVATION=NOT_ATTEMPTED")
        return 0
    except Exception:
        print("KMJ_POST_LIVE_ISOLATED_RECOVERY_DIAGNOSTIC=BLOCKED")
        print("RELEASE_RECEIPT_WRITTEN=NO APPROVAL_MUTATION=NONE ACTIVATION=NOT_ATTEMPTED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
