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
SPEC = importlib.util.spec_from_file_location(
    'dispatcher_upgrade', SCRIPTS / 'owner_upgrade_elite_fast_dispatcher_v3.py')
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
        # Historical V3 upgrade remains pinned to its reviewed successor.
        # The next distinct owner upgrade must bind that exact predecessor
        # and the current source; never repoint the old transaction authority.
        import ast
        source = (SCRIPTS / 'owner_upgrade_historical_disposition_controller.py').read_text()
        constants = {}
        for node in ast.parse(source).body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                name = node.targets[0].id
                if name in ('PREDECESSOR', 'APP'):
                    constants[name] = ast.literal_eval(node.value)
                elif name == 'PINS':
                    for key, value in zip(node.value.keys, node.value.values):
                        if isinstance(key, ast.Name) and key.id == 'APP':
                            constants['SUCCESSOR'] = ast.literal_eval(value)
        self.assertEqual(upgrade.NEW, constants['PREDECESSOR'])
        self.assertEqual(constants['SUCCESSOR'], hashlib.sha256(
            (SCRIPTS / constants['APP']).read_bytes()).hexdigest())
        self.assertEqual(upgrade.OLD, '042189331666e0a7823c58784cb1fb1d7b81a54624b8f4e59b8004e3fec475f5')

    def test_known_intermediate_dispatcher_can_upgrade_without_reenrollment(self):
        original_digest = upgrade.digest
        def fixture_digest(raw):
            if raw == self.old:
                return upgrade.INTERMEDIATE
            if raw == self.new:
                return upgrade.NEW
            return original_digest(raw)
        self.assertEqual(upgrade.INTERMEDIATE,
                         '3cf3ee4cda97082d329026128e103de90dac84f3f469256703346e9ae9a137a5')
        with patch.object(upgrade, 'digest', side_effect=fixture_digest):
            self.assertEqual(upgrade.transaction(
                self.target, self.wrapper, (self.marker,), self.source,
                uid=os.geteuid(), wrapper_bytes=self.launcher), 'DRY_RUN_UNCHANGED')
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(self.backups(), [])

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
