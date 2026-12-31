import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "production" / "owner_main_platform_release_prep.py"
SPEC = importlib.util.spec_from_file_location("owner_main_platform_release_prep", SCRIPT)
MOD = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MOD)

SHA_A = "1c44a7f2bcb6bc5c75c534efb716bd5654f9fda6"
SHA_LIVE = "412ac8d998c94789cf27a719e7b7cbdffbfb92cc"
LIVE_NAME = "platform-412ac8d998c9"


class FakeResult:
    def __init__(self, returncode: int = 0):
        self.returncode = returncode


def build_fake_host(tmp: Path) -> tuple[Path, Path, Path]:
    root = tmp / "kmjprod"
    backup_dir = tmp / "backups"
    backup_dir.mkdir(parents=True)
    shared = root / "shared" / "storage" / "app"
    shared.mkdir(parents=True)

    live_dir = root / "releases" / LIVE_NAME
    live_ops = live_dir / "scripts" / "operations"
    live_ops.mkdir(parents=True)
    for name in (
        "stage-fast-main-candidate-no-activation.sh",
        "materialize-main-platform-candidate-runtime.sh",
        "prepare-main-platform-local-recovery-exact.sh",
    ):
        (live_ops / name).write_text("#!/bin/bash\nexit 0\n", encoding="utf-8")

    live_app = live_dir / "apps" / "platform"
    live_app.mkdir(parents=True)
    os.symlink(str(root / "shared" / "storage"), str(live_app / "storage"))
    os.symlink(str(live_dir), str(root / "current"))

    approval_script = tmp / "owner_main_platform_production_approval.py"
    approval_script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
    return root, backup_dir, approval_script


def populate_candidate(root: Path, short_sha: str, *, with_storage_dir: bool = True, with_env: bool = False) -> Path:
    cand = root / "releases" / f"platform-{short_sha}"
    (cand / ".git").mkdir(parents=True, exist_ok=True)
    app = cand / "apps" / "platform"
    (app / "vendor").mkdir(parents=True, exist_ok=True)
    (app / "public" / "build").mkdir(parents=True, exist_ok=True)
    (app / "artisan").write_text("artisan", encoding="utf-8")
    (app / "vendor" / "autoload.php").write_text("autoload", encoding="utf-8")
    (app / "public" / "build" / "manifest.json").write_text("{}", encoding="utf-8")
    if with_storage_dir:
        (app / "storage" / "framework").mkdir(parents=True, exist_ok=True)
    if with_env:
        env_file = app / ".env"
        env_file.write_text("APP_ENV=production\n", encoding="utf-8")
        os.chmod(env_file, 0o600)
    return cand


class OwnerMainPlatformReleasePrepTests(unittest.TestCase):
    def test_parse_args_rejects_invalid_combinations(self):
        with self.assertRaises(MOD.Blocked) as ctx:
            MOD.parse_args(["--sha=not-a-sha"])
        self.assertEqual(str(ctx.exception), "SHA_INVALID")

        with self.assertRaises(MOD.Blocked) as ctx:
            MOD.parse_args([f"--sha={SHA_A}", "--apply"])
        self.assertEqual(str(ctx.exception), "APPLY_REQUIRES_BOTH_ATTEST_FLAGS")

        with self.assertRaises(MOD.Blocked) as ctx:
            MOD.parse_args([f"--sha={SHA_A}", "--attest-backup"])
        self.assertEqual(str(ctx.exception), "ATTEST_FLAGS_REQUIRE_APPLY")

    def test_full_five_step_apply_pipeline_links_storage_and_runs_in_order(self):
        with tempfile.TemporaryDirectory() as td:
            root, backup_dir, approval_script = build_fake_host(Path(td))
            calls: list[list[str]] = []

            def fake_runner(argv, check=False, env=None):
                calls.append(list(argv))
                joined = " ".join(argv)
                if "stage-fast-main-candidate-no-activation.sh" in joined:
                    populate_candidate(root, SHA_A[:12], with_storage_dir=True, with_env=False)
                elif "prepare-main-platform-local-recovery-exact.sh" in joined:
                    (backup_dir / f"pre-deploy-{SHA_A[:12]}.tar.gz").write_bytes(b"tar")
                    (backup_dir / f"pre-deploy-{SHA_A[:12]}.json").write_text("{}", encoding="utf-8")
                return FakeResult(0)

            args = MOD.parse_args([f"--sha={SHA_A}", "--apply", "--attest-backup", "--attest-rollback"])
            summary = MOD.execute_prep(
                args,
                root=root,
                backup_dir=backup_dir,
                approval_script=approval_script,
                runner=fake_runner,
                geteuid=lambda: 0,
                gethostname=lambda: "KMJ-elite",
            )

            self.assertEqual(summary["LIVE_RELEASE"], LIVE_NAME)
            self.assertEqual(summary["PREP_STAGE"], "BUILT_PASS")
            self.assertEqual(summary["PREP_STORAGE"], "LINKED_SHARED_STORAGE")
            self.assertEqual(summary["PREP_MATERIALIZE"], "PASS")
            self.assertEqual(summary["PREP_BACKUP"], "PASS")
            self.assertEqual(summary["PREP_APPROVAL"], "APPLIED_READY_FOR_SUPERVISOR")
            self.assertEqual(summary["MAIN_PLATFORM_RELEASE_PREP"], "PASS")
            self.assertEqual(len(calls), 4)
            self.assertIn("--apply", calls[-1])
            cand_storage = root / "releases" / f"platform-{SHA_A[:12]}" / "apps" / "platform" / "storage"
            self.assertTrue(cand_storage.is_symlink())
            self.assertEqual(cand_storage.resolve(strict=True), (root / "shared" / "storage").resolve(strict=True))

    def test_automatic_artifact_reuse_skips_completed_steps_in_dry_run(self):
        with tempfile.TemporaryDirectory() as td:
            root, backup_dir, approval_script = build_fake_host(Path(td))
            cand = populate_candidate(root, SHA_A[:12], with_storage_dir=False, with_env=True)
            os.symlink(str(root / "shared" / "storage"), str(cand / "apps" / "platform" / "storage"))
            (backup_dir / f"pre-deploy-{SHA_A[:12]}.tar.gz").write_bytes(b"tar")
            (backup_dir / f"pre-deploy-{SHA_A[:12]}.json").write_text("{}", encoding="utf-8")

            calls: list[list[str]] = []

            def fake_runner(argv, check=False, env=None):
                calls.append(list(argv))
                return FakeResult(0)

            args = MOD.parse_args([f"--sha={SHA_A}"])
            summary = MOD.execute_prep(
                args,
                root=root,
                backup_dir=backup_dir,
                approval_script=approval_script,
                runner=fake_runner,
                geteuid=lambda: 0,
                gethostname=lambda: "KMJ-elite",
            )

            self.assertEqual(summary["PREP_STAGE"], "ALREADY_BUILT_REUSED")
            self.assertEqual(summary["PREP_STORAGE"], "ALREADY_LINKED_REUSED")
            self.assertEqual(summary["PREP_MATERIALIZE"], "ALREADY_PRESENT_REUSED")
            self.assertEqual(summary["PREP_BACKUP"], "ALREADY_PRESENT_REUSED")
            self.assertEqual(summary["PREP_APPROVAL"], "DRY_RUN_PASS")
            self.assertEqual(len(calls), 1)
            self.assertNotIn("--apply", calls[0])

    def test_fail_closed_on_wrong_host_or_target_equals_live_or_unexpected_symlink(self):
        with tempfile.TemporaryDirectory() as td:
            root, backup_dir, approval_script = build_fake_host(Path(td))
            args = MOD.parse_args([f"--sha={SHA_A}"])

            with self.assertRaises(MOD.Blocked) as ctx:
                MOD.execute_prep(
                    args,
                    root=root,
                    backup_dir=backup_dir,
                    approval_script=approval_script,
                    geteuid=lambda: 1000,
                    gethostname=lambda: "KMJ-elite",
                )
            self.assertEqual(str(ctx.exception), "ELITE_ROOT_REQUIRED")

            live_args = MOD.parse_args([f"--sha={SHA_LIVE}"])
            with self.assertRaises(MOD.Blocked) as ctx:
                MOD.execute_prep(
                    live_args,
                    root=root,
                    backup_dir=backup_dir,
                    approval_script=approval_script,
                    geteuid=lambda: 0,
                    gethostname=lambda: "KMJ-elite",
                )
            self.assertEqual(str(ctx.exception), "TARGET_EQUALS_LIVE")

            cand = populate_candidate(root, SHA_A[:12], with_storage_dir=False, with_env=False)
            other_dir = Path(td) / "rogue"
            other_dir.mkdir()
            os.symlink(str(other_dir), str(cand / "apps" / "platform" / "storage"))
            with self.assertRaises(MOD.Blocked) as ctx:
                MOD.execute_prep(
                    args,
                    root=root,
                    backup_dir=backup_dir,
                    approval_script=approval_script,
                    geteuid=lambda: 0,
                    gethostname=lambda: "KMJ-elite",
                )
            self.assertEqual(str(ctx.exception), "CANDIDATE_STORAGE_UNEXPECTED_LINK")


if __name__ == "__main__":
    unittest.main()
