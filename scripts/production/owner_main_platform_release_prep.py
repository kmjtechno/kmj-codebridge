#!/usr/bin/env python3
"""KMJ-elite owner-root ONE-COMMAND Main Platform release preparation.

Eliminates multi-step manual staging, shared-storage symlinking, runtime
materialization, backup witness creation, and production approval drift while
preserving every fail-closed owner gate:

  1. Build immutable candidate (reused if already built for exact SHA)
  2. Link candidate apps/platform/storage -> /home/kmjprod/shared/storage
     (candidate directory only; live release is never modified)
  3. Materialize private live .env via materialize-main-platform-candidate-runtime.sh
  4. Create/verify pre-deploy backup witness + disposable PG restore
  5. Run owner_main_platform_production_approval.py (dry-run by default;
     writes approval only with --apply --attest-backup --attest-rollback)

Never activates production, never moves /home/kmjprod/current, and never
bypasses Supervisor production activation.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys

SHA40 = re.compile(r"^[a-f0-9]{40}$")
LIVE12 = re.compile(r"^platform-[a-f0-9]{12}$")

DEFAULT_ROOT = Path("/home/kmjprod")
DEFAULT_BACKUP_DIR = Path("/var/backups/kmj-platform")
DEFAULT_APPROVAL_SCRIPT = Path(__file__).resolve().parent / "owner_main_platform_production_approval.py"
SAFE_ENV = {
    "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "HOME": "/root",
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8",
}


class Blocked(Exception):
    pass


def require(ok: bool, code: str) -> None:
    if not ok:
        raise Blocked(code)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="One-command fail-closed Main Platform release preparation on KMJ-elite",
    )
    parser.add_argument("--sha", required=True, help="Exact 40-hex kmj-main-platform main commit SHA")
    parser.add_argument("--live", help="Optional expected live release (platform-<12hex>); auto-detected if omitted")
    parser.add_argument("--apply", action="store_true", help="Write protected production approval (requires both --attest flags)")
    parser.add_argument("--attest-backup", action="store_true", help="Owner attestation that local backup restore passed")
    parser.add_argument("--attest-rollback", action="store_true", help="Owner attestation that rollback basis is verified")
    parser.add_argument("--force-backup", action="store_true", help="Re-run backup witness script even if archive+json exist")
    args = parser.parse_args(argv)

    require(bool(SHA40.fullmatch(args.sha)), "SHA_INVALID")
    if args.live is not None:
        require(bool(LIVE12.fullmatch(args.live)), "LIVE_RELEASE_INVALID")
    if args.apply:
        require(args.attest_backup and args.attest_rollback, "APPLY_REQUIRES_BOTH_ATTEST_FLAGS")
    else:
        require(not args.attest_backup and not args.attest_rollback, "ATTEST_FLAGS_REQUIRE_APPLY")
    return args


def verify_elite_root(*, geteuid=None, gethostname=None) -> None:
    uid_fn = geteuid or getattr(os, "geteuid", lambda: 1)
    host_fn = gethostname or socket.gethostname
    require(uid_fn() == 0, "ELITE_ROOT_REQUIRED")
    require(host_fn().split(".")[0].lower() == "kmj-elite", "WRONG_HOST")


def resolve_live_release(root: Path, expected_live: str | None) -> str:
    current = root / "current"
    require(current.is_symlink(), "CURRENT_NOT_SYMLINK")
    resolved = current.resolve(strict=True)
    releases = (root / "releases").resolve(strict=True)
    require(resolved.parent == releases and bool(LIVE12.fullmatch(resolved.name)), "LIVE_RELEASE_UNTRUSTED")
    if expected_live is not None:
        require(resolved.name == expected_live, "LIVE_RELEASE_MISMATCH")
    return resolved.name


def verify_shared_storage(root: Path, live_release: str) -> Path:
    shared = (root / "shared" / "storage").resolve(strict=True)
    shared_app = shared / "app"
    require(shared.is_dir() and not (root / "shared" / "storage").is_symlink(), "SHARED_STORAGE_INVALID")
    require(shared_app.is_dir() and not shared_app.is_symlink(), "SHARED_STORAGE_APP_MISSING")
    live_storage = root / "releases" / live_release / "apps" / "platform" / "storage"
    require(live_storage.is_symlink() and live_storage.resolve(strict=True) == shared, "LIVE_STORAGE_NOT_SHARED")
    return shared


def candidate_built(candidate: Path) -> bool:
    app = candidate / "apps" / "platform"
    return (
        (candidate / ".git").is_dir()
        and not (candidate / ".git").is_symlink()
        and (app / "artisan").is_file()
        and (app / "vendor" / "autoload.php").is_file()
        and (app / "public" / "build" / "manifest.json").is_file()
    )


def ensure_candidate_shared_storage(candidate: Path, shared: Path) -> str:
    app = candidate / "apps" / "platform"
    require(app.is_dir() and not app.is_symlink(), "CANDIDATE_APP_MISSING")
    storage = app / "storage"
    if storage.is_symlink():
        require(storage.resolve(strict=True) == shared, "CANDIDATE_STORAGE_UNEXPECTED_LINK")
        return "ALREADY_LINKED_REUSED"
    if storage.exists():
        require(storage.is_dir(), "CANDIDATE_STORAGE_NOT_DIR")
        # Safety fence: only remove a scaffold directory strictly inside this candidate.
        require(storage.resolve(strict=True).parent == app.resolve(strict=True), "CANDIDATE_STORAGE_PATH_UNSAFE")
        shutil.rmtree(storage)
    os.symlink(str(shared), str(storage))
    require(storage.is_symlink() and storage.resolve(strict=True) == shared, "CANDIDATE_STORAGE_LINK_VERIFY_FAILED")
    return "LINKED_SHARED_STORAGE"


def env_already_materialized(candidate: Path) -> bool:
    env_path = candidate / "apps" / "platform" / ".env"
    if not env_path.exists() or env_path.is_symlink():
        return False
    st = env_path.lstat()
    return stat.S_ISREG(st.st_mode) and (st.st_mode & 0o077) == 0 and st.st_size > 0


def backup_witness_present(backup_dir: Path, short_sha: str) -> bool:
    archive = backup_dir / f"pre-deploy-{short_sha}.tar.gz"
    witness = backup_dir / f"pre-deploy-{short_sha}.json"
    return (
        archive.is_file()
        and not archive.is_symlink()
        and archive.stat().st_size > 0
        and witness.is_file()
        and not witness.is_symlink()
        and witness.stat().st_size > 0
    )


def run_step(argv: list[str], error_code: str, *, runner=subprocess.run, env: dict[str, str] = SAFE_ENV) -> None:
    result = runner(argv, check=False, env=env)
    require(result.returncode == 0, error_code)


def execute_prep(
    args: argparse.Namespace,
    *,
    root: Path = DEFAULT_ROOT,
    backup_dir: Path = DEFAULT_BACKUP_DIR,
    approval_script: Path = DEFAULT_APPROVAL_SCRIPT,
    runner=subprocess.run,
    geteuid=None,
    gethostname=None,
) -> dict[str, str]:
    verify_elite_root(geteuid=geteuid, gethostname=gethostname)
    live = resolve_live_release(root, args.live)
    short = args.sha[:12]
    require(live != f"platform-{short}", "TARGET_EQUALS_LIVE")
    shared = verify_shared_storage(root, live)

    ops = root / "current" / "scripts" / "operations"
    stage_script = ops / "stage-fast-main-candidate-no-activation.sh"
    materialize_script = ops / "materialize-main-platform-candidate-runtime.sh"
    backup_script = ops / "prepare-main-platform-local-recovery-exact.sh"
    for script, code in (
        (stage_script, "STAGE_SCRIPT_MISSING"),
        (materialize_script, "MATERIALIZE_SCRIPT_MISSING"),
        (backup_script, "BACKUP_SCRIPT_MISSING"),
        (approval_script, "APPROVAL_SCRIPT_MISSING"),
    ):
        require(script.is_file() and not script.is_symlink(), code)

    candidate = root / "releases" / f"platform-{short}"
    summary: dict[str, str] = {"LIVE_RELEASE": live, "CANDIDATE_SHA": args.sha}

    if candidate_built(candidate):
        summary["PREP_STAGE"] = "ALREADY_BUILT_REUSED"
    else:
        run_step(["/bin/bash", str(stage_script), args.sha], "STAGE_BUILD_FAILED", runner=runner)
        require(candidate_built(candidate), "STAGE_ARTIFACTS_INCOMPLETE")
        summary["PREP_STAGE"] = "BUILT_PASS"

    summary["PREP_STORAGE"] = ensure_candidate_shared_storage(candidate, shared)

    if env_already_materialized(candidate):
        summary["PREP_MATERIALIZE"] = "ALREADY_PRESENT_REUSED"
    else:
        run_step(["/bin/bash", "-p", str(materialize_script), args.sha, live], "MATERIALIZE_FAILED", runner=runner)
        summary["PREP_MATERIALIZE"] = "PASS"

    if not args.force_backup and backup_witness_present(backup_dir, short):
        summary["PREP_BACKUP"] = "ALREADY_PRESENT_REUSED"
    else:
        run_step(["/bin/bash", str(backup_script), args.sha, live], "BACKUP_WITNESS_FAILED", runner=runner)
        require(backup_witness_present(backup_dir, short), "BACKUP_WITNESS_MISSING_AFTER_RUN")
        summary["PREP_BACKUP"] = "PASS"

    approve_argv = [
        "/usr/bin/python3",
        "-I",
        "-B",
        str(approval_script),
        f"--sha={args.sha}",
        f"--live={live}",
    ]
    if args.apply:
        approve_argv.extend(["--apply", "--attest-backup", "--attest-rollback"])
    run_step(approve_argv, "PRODUCTION_APPROVAL_FAILED", runner=runner)
    summary["PREP_APPROVAL"] = "APPLIED_READY_FOR_SUPERVISOR" if args.apply else "DRY_RUN_PASS"
    summary["MAIN_PLATFORM_RELEASE_PREP"] = "PASS"
    return summary


def main(argv: list[str] | None = None) -> int:
    try:
        args = parse_args(argv)
        summary = execute_prep(args)
        for key, value in summary.items():
            print(f"{key}={value}")
        return 0
    except Blocked as exc:
        print(f"MAIN_PLATFORM_RELEASE_PREP=BLOCKED:{exc}")
        return 2
    except (OSError, ValueError, RuntimeError):
        print("MAIN_PLATFORM_RELEASE_PREP=BLOCKED:LOCAL_GUARD_EXCEPTION")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
