#!/usr/bin/env python3
"""Fixed Elite recovery maintenance; no approval, admission or activation writes.

Collectors are an independently pinned immutable closure, not downloaded at run
time. Existing recovery witness is rehashed; uploads are actually restored into
scratch; DB migration/rollback rehearsal runs only in its disposable DB.
No claim of a newly captured production database backup or physical rollback.
"""
import contextlib
import fcntl
import hashlib
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import time
from types import SimpleNamespace

ROOT = Path("/opt/kmj-main-platform-recovery-refresh")
PINS = {
    "elite_collect_backup_receipts.py": "f8a15c57196a09ddd608d2456964fa9bd0f2929bf202253ef039921c3f196995",
    "verify-elite-local-upload-restore-20261119.py": "c803fe70a64bff3b1ed0fd094f4da331682139c53623edfd9c42349e5f6ef24e",
    "elite_collect_staging_origin_receipt.py": "ae4f0639e5c74c4115ce120052d11238a2a0f97e62512c5e62e7c21e566d9080",
    "release_admission_receipts.py": "43be3adb41b567a1712afa3771ac2fa88268ca3c4ce17d734c6578ac59a48ddc",
    "release_receipt_store.py": "cbcee357b0017926a0be1b6e826d96e52dcc3bd5264bc0a0e8d227dda5608512",
    "main_platform_autopublish_gate.py": "b4868a88e7c79f3311c064a7fff2515bc1a9b019b4d1dbc43c727db2c4ebd0ea",
    "elite_prepare_rehearsal.py": "e57c7ea877ac3b71f7e337fe609fe60ab7a60dd763d835b384cc1ff24dd73bd6",
    "elite_collect_rollback_rehearsal_receipt.py": "3d74a18854a44fb3f9391c624ef90f51257e9e5ef357835b0500e6576e929afd",
    "elite_rehearsal_hba.py": "38d72d4c9b80d021712fe3ad95b7883bc8bece55b4cbd0a5dc07e0e2f3424813",
    "rehearse-app-http-db-rollback-20261029.py": "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
    "elite_derive_migration_storage_receipt.py": "8465068765b1ba1fafdeb66e1fc3c65017d7f6f72d6e90ec8f1dfb544722ba4f",
    "elite_collect_public_qa_receipt.py": "ac0b4c911a96caa84036473e76dd319542296ad546cb8bb8894b840768e59b80",
    "check-staging-readback.py": "d0bb11d45997da9eac4cbe58234e48d5e25f246148907e843e30d1d365e5c5c1",
    "owner_main_platform_production_approval.py": "45b28a2d912c5e5b748ee4ec7c9df76e4b28e0ef32a23cc831169fe315136200"
}
LOCKS = (Path("/run/lock/kmj-main-platform-autopublish.lock"),
         Path("/run/lock/kmj-main-platform-production-release.lock"))
KINDS = ("staging-origin", "public-qa", "backup-witness", "disposable-restore",
         "rollback-rehearsal", "migration-storage")
SHA = re.compile(r"[a-f0-9]{40}\Z")
RELEASE = re.compile(r"platform-[a-f0-9]{12}\Z")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/nonexistent",
       "LANG": "C", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
       "GIT_CONFIG_COUNT": "0", "GIT_TERMINAL_PROMPT": "0"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def verify_closure():
    for directory in (Path("/"), Path("/opt"), ROOT):
        s = directory.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o7022,
                "CLOSURE_DIRECTORY")
    require(not ROOT.lstat().st_mode & 0o077, "CLOSURE_PRIVATE")
    require(set(p.name for p in ROOT.iterdir()) == set(PINS) | {Path(__file__).name},
            "CLOSURE_LAYOUT")
    for name, digest in PINS.items():
        fd = os.open(ROOT / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, "rb") as f:
            s = os.fstat(f.fileno())
            require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
                    and not s.st_mode & 0o7022 and 0 < s.st_size <= 65536, "CLOSURE_FILE")
            raw = f.read(65537)
            require(len(raw) == s.st_size and os.fstat(f.fileno()).st_ctime_ns == s.st_ctime_ns
                    and hashlib.sha256(raw).hexdigest() == digest, "CLOSURE_DIGEST")


@contextlib.contextmanager
def release_locks():
    with contextlib.ExitStack() as stack:
        for path in LOCKS:
            fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
            stack.callback(os.close, fd)
            s = os.fstat(fd)
            require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
                    and stat.S_IMODE(s.st_mode) == 0o600, "LOCK_IDENTITY")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            t = path.lstat()
            require((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino), "LOCK_DRIFT")
        yield


def parse_refs(text):
    rows = {}
    for line in text.splitlines():
        fields = line.split()
        require(len(fields) == 2 and SHA.fullmatch(fields[0])
                and fields[1] in ("refs/heads/main", "refs/heads/staging-approved")
                and fields[1] not in rows, "REF_FORMAT")
        rows[fields[1]] = fields[0]
    require(len(rows) == 2 and len(set(rows.values())) == 1, "REF_MISMATCH")
    return rows["refs/heads/main"]


def remote_candidate():
    p = subprocess.run(
        ["/usr/bin/git", "-c", "credential.helper=", "ls-remote", "--exit-code",
         "https://github.com/kmjtechno/kmj-main-platform.git",
         "refs/heads/main", "refs/heads/staging-approved"],
        cwd="/", env=ENV, capture_output=True, text=True, timeout=25, check=False)
    require(p.returncode == 0 and 0 < len(p.stdout) <= 4096, "REMOTE_REFS_UNAVAILABLE")
    return parse_refs(p.stdout)


def coordinate(deps):
    """Execute bounded reviewed collectors; failure leaves workspace for owner review."""
    sha, prev = deps.remote(), deps.live()
    require(isinstance(sha, str) and SHA.fullmatch(sha)
            and isinstance(prev, str) and RELEASE.fullmatch(prev)
            and prev != "platform-" + sha[:12], "RELEASE_IDENTITY")

    def guard():
        require(deps.live() == prev, "LIVE_DRIFT")
        require(deps.remote() == sha, "REMOTE_DRIFT")
        require(deps.candidate(sha) == sha, "CANDIDATE_UNVERIFIED")

    guard()
    # Fail before expensive recovery work when staged origin is not exact.
    deps.stage_check(sha, prev)
    # Do not report readiness with a leftover disposable DB/config even when receipts are fresh.
    require(not deps.workspace_exists(sha), "EXISTING_REHEARSAL_REQUIRES_REVIEW")
    if not all(deps.fresh(kind, sha, prev) for kind in KINDS[2:]):
        deps.backup(sha, prev)
        guard()
        deps.prepare(sha, prev)
        guard()
        deps.rollback(sha, prev)
        guard()
        deps.cleanup(sha, prev)
        deps.derive(sha, prev)
    guard()
    # Refresh public evidence last, after the potentially long rehearsal.
    deps.public_refresh(sha, prev)
    guard()
    require(not deps.workspace_exists(sha), "REHEARSAL_CLEANUP_NOT_VERIFIED")
    require(all(deps.fresh(kind, sha, prev) for kind in KINDS), "RECEIPTS_NOT_ALL_FRESH")
    deps.approval_inspect(sha, prev)
    guard()
    return sha, prev


def main():
    try:
        require(len(sys.argv) == 1 and os.geteuid() == 0
                and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
        verify_closure()
        sys.path.insert(0, str(ROOT))
        import elite_collect_staging_origin_receipt as stage
        import elite_collect_public_qa_receipt as public
        import elite_collect_backup_receipts as backup
        import elite_prepare_rehearsal as prepare
        import elite_collect_rollback_rehearsal_receipt as rollback
        import elite_derive_migration_storage_receipt as derive
        import main_platform_autopublish_gate as gate
        import owner_main_platform_production_approval as approval
        import release_admission_receipts as ra
        import release_receipt_store as store

        def checked(module, mode, sha, prev):
            require(module.main(["collector", mode, sha, prev]) == 0, "COLLECTOR_BLOCKED")

        def fresh(kind, sha, prev):
            r = store.read_protected(stage.RECEIPT_DIR / f"{kind}-{sha[:12]}.json")
            return (isinstance(r, dict) and r.get("kind") == kind
                    and ra.receipt_problem(r, sha, prev, int(time.time())) is None)

        def stage_check(sha, prev):
            checked(stage, "--check", sha, prev)
            checked(public, "--check", sha, prev)

        def public_refresh(sha, prev):
            checked(stage, "--write", sha, prev)
            checked(public, "--write", sha, prev)

        def inspect(sha, prev):
            approval.configure(sha, prev)
            approval.inspect_host()

        deps = SimpleNamespace(
            remote=remote_candidate, live=gate.live_release, candidate=gate.candidate_sha,
            stage_check=stage_check, fresh=fresh,
            workspace_exists=lambda sha: os.path.lexists(prepare.CONFIG)
            or os.path.lexists(prepare.BASE / sha[:12]),
            backup=lambda sha, prev: checked(backup, "--write", sha, prev),
            prepare=lambda sha, prev: checked(prepare, "--write", sha, prev),
            rollback=lambda sha, prev: checked(rollback, "--write", sha, prev),
            cleanup=lambda sha, prev: checked(prepare, "--cleanup", sha, prev),
            derive=lambda sha, prev: checked(derive, "--write", sha, prev),
            public_refresh=public_refresh, approval_inspect=inspect,
        )
        with release_locks():
            coordinate(deps)
        print("KMJ_RECOVERY_REFRESH=PASS")
        print("APPROVAL_PREFLIGHT=PASS OWNER_ATTESTATION_REQUIRED=YES")
        print("APPROVAL_MUTATION=NONE ADMISSION_MUTATION=NONE PRODUCTION_ACTIVATION=NOT_ATTEMPTED")
        return 0
    except Exception:
        # No raw exceptions, credentials, SQL, headers or paths leave the service.
        print("KMJ_RECOVERY_REFRESH=BLOCKED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
