"""Disposable V3 dispatcher upgrade qualification; never touch the live host."""
from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import stat
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts' / 'production'
HISTORICAL_DISPATCHER = Path(__file__).resolve().parent / 'fixtures' / 'elite-fast-release-v2-ba82d12ce715.py.txt'
SPEC = importlib.util.spec_from_file_location(
    'dispatcher_upgrade', SCRIPTS / 'owner_upgrade_elite_universal_request.py')
upgrade = None
if os.name == 'posix':
    import fcntl
    upgrade = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(upgrade)


@unittest.skipUnless(os.name == 'posix' and hasattr(os, 'O_NOFOLLOW'), 'Linux custody')
class DispatcherUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.target = self.root / 'dispatcher.py'
        self.wrapper = self.root / 'wrapper'
        self.source = self.root / 'candidate.py'
        self.marker = self.root / 'v3-policy'
        self.old = b'# legacy fixture\n'
        self.new = b'# V3 fixture\n'
        self.launcher = b'#!/bin/sh\n'
        for file, raw, mode in (
                (self.target, self.old, 0o755),
                (self.wrapper, self.launcher, 0o755),
                (self.source, self.new, 0o600)):
            file.write_bytes(raw)
            file.chmod(mode)
        self.marker.symlink_to(self.root / 'missing-policy')
        # CI temporary roots are under a sticky /tmp. Test the fixed-root
        # ancestor validator separately; the transaction still uses actual
        # leaf no-follow, inode, uid, mode, fsync, flock and replacement.
        def fixture_parents(file, uid):
            self.assertTrue(file.is_relative_to(self.root))
            self.assertEqual(uid, os.geteuid())
            for folder in file.parents:
                if not folder.is_relative_to(self.root):
                    break
                self.assertFalse(folder.is_symlink())
                self.assertEqual(folder.stat().st_uid, uid)
                self.assertFalse(folder.stat().st_mode & 0o022)
        self.real_parents = upgrade.trusted_parents
        mock = patch.object(upgrade, 'trusted_parents', side_effect=fixture_parents)
        mock.start()
        self.addCleanup(mock.stop)

    def run_transaction(self, apply=False):
        return upgrade.transaction(
            self.target, self.wrapper, (self.marker,), self.source,
            apply=apply, uid=os.geteuid(), old=upgrade.digest(self.old),
            new=upgrade.digest(self.new), wrapper_bytes=self.launcher)

    def backups(self):
        return list(self.root.glob('.dispatcher-v3-upgrade-*/dispatcher.original.py'))

    def test_successor_pin_matches_exact_reviewed_dispatcher(self):
        spec = importlib.util.spec_from_file_location(
            'request_candidate', SCRIPTS / 'elite_universal_v3_request_candidate.py')
        candidate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(candidate)
        raw = HISTORICAL_DISPATCHER.read_bytes()
        self.assertEqual(upgrade.OLD, hashlib.sha256(raw).hexdigest())
        self.assertEqual(upgrade.NEW, hashlib.sha256(candidate.build_candidate(raw)).hexdigest())
        # A subsequent dispatcher version must never be accepted by this historical installer.
        with self.assertRaisesRegex(ValueError, 'PREDECESSOR_MISMATCH'):
            candidate.build_candidate((SCRIPTS / 'elite_fast_release_v2.py').read_bytes())

    def test_dry_run_is_read_only_then_exact_atomic_upgrade(self):
        before = self.target.stat().st_ino
        self.assertEqual(self.run_transaction(), 'DRY_RUN_UNCHANGED')
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(self.backups(), [])
        self.assertEqual(self.run_transaction(True), 'UPGRADED_BACKUP_PRESERVED')
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertNotEqual(self.target.stat().st_ino, before)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o755)
        self.assertEqual(self.wrapper.read_bytes(), self.launcher)
        self.assertTrue(self.marker.is_symlink())
        self.assertEqual(len(self.backups()), 1)
        self.assertEqual(self.backups()[0].read_bytes(), self.old)
        self.assertEqual(self.backups()[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.run_transaction(True), 'ALREADY_INSTALLED')
        self.assertEqual(len(self.backups()), 1)

    def test_single_command_generates_only_exact_installed_successor(self):
        raw = HISTORICAL_DISPATCHER.read_bytes()
        self.target.write_bytes(raw)
        self.source.unlink()
        args = (self.target, self.wrapper, (self.marker,), None)
        kwargs = dict(uid=os.geteuid(), wrapper_bytes=self.launcher)
        self.assertEqual(upgrade.transaction(*args, **kwargs), 'DRY_RUN_UNCHANGED')
        self.assertEqual(self.target.read_bytes(), raw)
        self.assertEqual(self.backups(), [])
        self.assertEqual(upgrade.transaction(*args, apply=True, **kwargs),
                         'UPGRADED_BACKUP_PRESERVED')
        self.assertEqual(upgrade.digest(self.target.read_bytes()), upgrade.NEW)
        self.assertEqual(self.backups()[0].read_bytes(), raw)
        self.assertEqual(upgrade.transaction(*args, apply=True, **kwargs),
                         'ALREADY_INSTALLED')
        self.assertEqual(len(self.backups()), 1)
        self.assertFalse(self.source.exists())
        current = (SCRIPTS / 'elite_fast_release_v2.py').read_bytes()
        self.target.write_bytes(current)
        with self.assertRaisesRegex(upgrade.Blocked, 'PREDECESSOR_MISMATCH'):
            upgrade.transaction(*args, apply=True, **kwargs)
        self.assertEqual(self.target.read_bytes(), current)
        self.assertEqual(len(self.backups()), 1)

    def test_denies_wrong_source_predecessor_wrapper_or_missing_fence(self):
        cases = [
            (self.source, b'bad candidate', 'SUCCESSOR_MISMATCH'),
            (self.target, b'unknown predecessor', 'PREDECESSOR_MISMATCH'),
            (self.wrapper, b'unknown launcher', 'WRAPPER_MISMATCH'),
        ]
        for file, raw, code in cases:
            with self.subTest(code=code):
                original = file.read_bytes()
                file.write_bytes(raw)
                with self.assertRaisesRegex(upgrade.Blocked, code):
                    self.run_transaction(True)
                self.assertEqual(file.read_bytes(), raw)
                file.write_bytes(original)
        self.marker.unlink()
        with self.assertRaisesRegex(upgrade.Blocked, 'V3_FENCE_REQUIRED'):
            self.run_transaction(True)
        self.assertEqual(self.backups(), [])
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_rejects_untrusted_source_and_hardlinked_target(self):
        self.source.chmod(0o666)
        with self.assertRaisesRegex(upgrade.Blocked, 'FILE_UNTRUSTED'):
            self.run_transaction(True)
        self.source.chmod(0o600)
        os.link(self.target, self.root / 'linked-target')
        with self.assertRaisesRegex(upgrade.Blocked, 'FILE_UNTRUSTED'):
            self.run_transaction(True)
        self.assertEqual(self.backups(), [])

    def test_concurrent_upgrade_denies_before_mutation(self):
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(upgrade.Blocked, 'UPGRADE_BUSY'):
                self.run_transaction(True)
        finally:
            os.close(fd)
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(self.backups(), [])

    def test_failed_replace_preserves_original_and_backup(self):
        with patch.object(upgrade.os, 'replace', side_effect=OSError('synthetic')):
            with self.assertRaises(OSError):
                self.run_transaction(True)
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(self.backups()[0].read_bytes(), self.old)

    def test_unknown_after_replace_never_restores_legacy(self):
        original = upgrade.snapshot
        observed = False

        def readback(file, *args):
            nonlocal observed
            if file == self.target and file.read_bytes() == self.new:
                observed = True
                raise upgrade.Blocked('synthetic readback failure')
            return original(file, *args)

        with patch.object(upgrade, 'snapshot', side_effect=readback):
            with self.assertRaisesRegex(upgrade.Blocked, 'synthetic readback failure'):
                self.run_transaction(True)
        self.assertTrue(observed)
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertEqual(self.backups()[0].read_bytes(), self.old)

    def test_root_ancestor_validator_denies_writable_or_linked_parents(self):
        file = Path('/owner/trusted/source.py')
        good = SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
        with patch.object(Path, 'lstat', return_value=good):
            self.real_parents(file)
        for bad in (
                SimpleNamespace(st_mode=stat.S_IFDIR | 0o777, st_uid=0),
                SimpleNamespace(st_mode=stat.S_IFLNK | 0o755, st_uid=0),
                SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=1)):
            with patch.object(Path, 'lstat', autospec=True, side_effect=lambda p: bad if p == file.parent else good):
                with self.assertRaisesRegex(upgrade.Blocked, 'PARENT_UNTRUSTED'):
                    self.real_parents(file)

    def test_cli_denies_without_owner_confirmation(self):
        with patch.object(upgrade.os, 'geteuid', return_value=0), \
             patch.object(upgrade.socket, 'gethostname', return_value='KMJ-elite'), \
             patch.object(upgrade, 'transaction') as tx, redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(upgrade.Blocked, 'OWNER_CONFIRMATION_REQUIRED'):
                upgrade.main(['--reviewed-local-source', str(self.source), '--apply'])
            tx.assert_not_called()


if __name__ == '__main__':
    unittest.main()
