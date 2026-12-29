"""Unit tests for KMJ-elite Main Platform candidate continuity wirer."""
import importlib.util
import os
from pathlib import Path
import stat
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'production' / 'main_platform_wire_continuity.py'


def load_module():
    spec = importlib.util.spec_from_file_location('main_platform_wire_continuity', SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


wire = load_module()
LIVE_SHA = 'da5ef80adf10' + '0' * 28
CAND_SHA = '41e8f09cdb33' + '1' * 28


class ContinuityWireTest(unittest.TestCase):
    def _setup_layout(self, root: Path):
        releases = root / 'releases'
        shared = root / 'shared' / 'storage'
        shared.mkdir(parents=True)
        backup = root / 'backups'

        live = releases / f'platform-{LIVE_SHA[:12]}'
        (live / 'apps' / 'platform' / 'public').mkdir(parents=True)
        (live / 'apps' / 'platform' / 'public' / 'index.php').write_text('<?php\n', encoding='utf-8')
        live_env = live / 'apps' / 'platform' / '.env'
        live_env.write_text('APP_ENV=production\n', encoding='utf-8')
        os.chmod(live_env, 0o600)

        cand = releases / f'platform-{CAND_SHA[:12]}'
        (cand / 'apps' / 'platform' / 'public' / 'assets').mkdir(parents=True)
        (cand / 'apps' / 'platform' / 'public' / 'index.php').write_text('<?php\n', encoding='utf-8')
        (cand / 'apps' / 'platform' / 'storage').mkdir(parents=True)
        (cand / 'apps' / 'platform' / 'storage' / '.gitignore').write_text('*\n', encoding='utf-8')

        current = root / 'current'
        current.symlink_to(live)
        return releases, current, shared, backup, cand

    def test_dry_run_makes_no_changes(self):
        if os.name == 'nt':
            self.skipTest('POSIX symlink/mode semantics verified on Linux')
        with tempfile.TemporaryDirectory() as tmp:
            releases, current, shared, backup, cand = self._setup_layout(Path(tmp))
            res = wire.wire_candidate_continuity(
                CAND_SHA,
                apply=False,
                releases_root=releases,
                current_link=current,
                shared_storage=shared,
                backup_root=backup,
            )
            self.assertEqual(res['status'], 'DRY_RUN_UNCHANGED')
            self.assertEqual(res['plannedActions'], [
                'LINK_SHARED_STORAGE',
                'COPY_PRIVATE_ENV',
                'APPLY_LEAST_PRIVILEGE_WWW_ACLS',
            ])
            self.assertFalse((cand / 'apps' / 'platform' / 'storage').is_symlink())
            self.assertFalse((cand / 'apps' / 'platform' / '.env').exists())

    def test_apply_wires_storage_env_and_verifies_acls(self):
        if os.name == 'nt':
            self.skipTest('POSIX symlink/mode semantics verified on Linux')
        with tempfile.TemporaryDirectory() as tmp:
            releases, current, shared, backup, cand = self._setup_layout(Path(tmp))
            calls = []

            def runner(argv, timeout=15):
                calls.append(argv)
                if argv[0] == wire.RUNUSER and argv[-1].endswith('.env'):
                    return 1  # www-data blocked (safe)
                return 0

            res = wire.wire_candidate_continuity(
                CAND_SHA,
                apply=True,
                releases_root=releases,
                current_link=current,
                shared_storage=shared,
                backup_root=backup,
                runner=runner,
            )
            self.assertEqual(res['status'], 'CONTINUITY_WIRED_NOT_ACTIVATED')
            self.assertFalse(res['productionMutated'])
            storage = cand / 'apps' / 'platform' / 'storage'
            self.assertTrue(storage.is_symlink())
            self.assertEqual(storage.resolve(strict=True), shared.resolve(strict=True))
            env_path = cand / 'apps' / 'platform' / '.env'
            self.assertTrue(env_path.is_file())
            self.assertEqual(stat.S_IMODE(env_path.lstat().st_mode), 0o600)
            self.assertTrue(any(p.name.startswith('platform-41e8f09cdb33-git-storage-') for p in backup.iterdir()))
            self.assertGreaterEqual(len(calls), 5)

    def test_rejects_live_sha_and_exposed_env(self):
        if os.name == 'nt':
            self.skipTest('POSIX symlink/mode semantics verified on Linux')
        with tempfile.TemporaryDirectory() as tmp:
            releases, current, shared, backup, _ = self._setup_layout(Path(tmp))
            with self.assertRaisesRegex(wire.Blocked, 'CANDIDATE_IS_ALREADY_LIVE'):
                wire.wire_candidate_continuity(
                    LIVE_SHA,
                    apply=False,
                    releases_root=releases,
                    current_link=current,
                    shared_storage=shared,
                    backup_root=backup,
                )
            with self.assertRaisesRegex(wire.Blocked, 'WWW_ENV_EXPOSED_BLOCKED'):
                wire.wire_candidate_continuity(
                    CAND_SHA,
                    apply=True,
                    releases_root=releases,
                    current_link=current,
                    shared_storage=shared,
                    backup_root=backup,
                    runner=lambda argv, timeout=15: 0,  # simulates .env readable by www-data
                )


if __name__ == '__main__':
    unittest.main()
