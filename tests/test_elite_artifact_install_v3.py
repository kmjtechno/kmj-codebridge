"""Disposable filesystem tests; no account, service, key, network or host mutation."""
import importlib.util
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / "scripts/production/owner_install_elite_artifact_release_v3.py"
spec = importlib.util.spec_from_file_location("artifact_installer_v3_test", SOURCE)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class FixtureHost:
    """Only disposable fixture parents replace the production root-account check."""
    def __init__(self, root):
        self.root = root
        self.on_sync = None

    def root_parents(self, file):
        path = Path(file)
        assert path.is_relative_to(self.root)
        assert all(not parent.is_symlink() for parent in path.parents if parent.is_relative_to(self.root))

    def regular_bytes(self, file, limit, **_):
        return installer.file_snapshot(self, file, limit)["data"]

    def trusted_directory(self, folder, uid=0, private=False):
        st = os.lstat(folder)
        assert stat.S_ISDIR(st.st_mode) and st.st_uid == uid
        assert not st.st_mode & (0o077 if private else 0o022)

    def sync_directory(self, folder):
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        if self.on_sync:
            self.on_sync(folder)


@unittest.skipUnless(os.name == "posix" and hasattr(os, "O_NOFOLLOW"), "Linux owner installer")
class ArtifactInstallerTransactionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="kmj-v3-install-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.host = FixtureHost(self.root)
        self.created = []
        self.migrated = []
        self.target = self.root / "installed-signer.mjs"
        self.old = b"owner-reviewed-old-source\n"
        self.new = b"owner-reviewed-new-source-with-channel-guard\n"
        self.target.write_bytes(self.old)
        self.target.chmod(0o755)
        self.backup = self.root / "original.backup"
        installer.install_file(self.host, self.backup, self.old, self.created,
                               mode=0o600, backup=True)

    def migrate(self):
        installer.replace_known(self.host, self.target, self.old, self.new,
                                self.migrated, self.created)

    def rollback(self):
        installer.rollback_installation(self.host, self.migrated, self.created)

    def fail_after_replace(self):
        def fail(_):
            if self.target.read_bytes() == self.new:
                raise OSError("injected directory fsync failure after replacement")
        self.host.on_sync = fail
        with self.assertRaisesRegex(OSError, "after replacement"):
            self.migrate()
        self.host.on_sync = None

    def test_post_replace_fsync_failure_is_tracked_and_restores_original_mode(self):
        self.fail_after_replace()
        self.assertEqual(len(self.migrated), 1)
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertTrue(self.backup.exists())
        backup_seen_during_restore = []
        self.host.on_sync = lambda _: backup_seen_during_restore.append(
            self.backup.exists()) if self.target.read_bytes() == self.old else None
        self.rollback()
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o755)
        self.assertTrue(backup_seen_during_restore[0])
        self.assertFalse(self.backup.exists())
        self.assertEqual(list(self.root.iterdir()), [self.target])

    def test_unknown_replacement_bytes_preserve_all_backups_and_mutations(self):
        self.fail_after_replace()
        self.target.write_bytes(b"independent-owner-change\n")
        with self.assertRaisesRegex(installer.Blocked, "ROLLBACK_TARGET_CHANGED"):
            self.rollback()
        self.assertEqual(self.target.read_bytes(), b"independent-owner-change\n")
        self.assertEqual(self.backup.read_bytes(), self.old)

    def test_identical_bytes_from_another_inode_are_not_our_replacement(self):
        self.fail_after_replace()
        replacement = self.root / "owner-replacement.mjs"
        replacement.write_bytes(self.new)
        replacement.chmod(0o644)
        os.replace(replacement, self.target)
        with self.assertRaisesRegex(installer.Blocked, "ROLLBACK_TARGET_CHANGED"):
            self.rollback()
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertEqual(self.backup.read_bytes(), self.old)

    def test_post_create_file_fsync_failure_records_full_inode_for_rollback(self):
        policy = self.root / "policy.json"
        with mock.patch.object(installer.os, "fsync", side_effect=OSError("injected file fsync")):
            with self.assertRaisesRegex(OSError, "file fsync"):
                installer.install_file(self.host, policy, b'{"enabled":true}\n', self.created)
        self.assertEqual(self.created[-1]["file"], policy)
        self.assertEqual(policy.read_bytes(), b'{"enabled":true}\n')
        self.rollback()
        self.assertFalse(policy.exists())
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_post_create_directory_fsync_failure_records_policy_before_error(self):
        policy = self.root / "policy.json"
        self.host.on_sync = lambda _: (_ for _ in ()).throw(OSError("injected policy directory fsync"))
        with self.assertRaisesRegex(OSError, "policy directory fsync"):
            installer.install_file(self.host, policy, b'{"enabled":true}\n', self.created)
        self.host.on_sync = None
        self.assertEqual(self.created[-1]["file"], policy)
        self.rollback()
        self.assertFalse(policy.exists())

    def test_partial_new_file_write_is_removed_only_for_its_exact_owned_prefix(self):
        policy = self.root / "policy.json"
        write = os.write
        calls = 0

        def short_write(fd, data):
            nonlocal calls
            calls += 1
            if calls == 1:
                return write(fd, data[:5])
            raise OSError("injected partial write")

        with mock.patch.object(installer.os, "write", side_effect=short_write):
            with self.assertRaisesRegex(OSError, "partial write"):
                installer.install_file(self.host, policy, b'{"enabled":true}\n', self.created)
        self.assertEqual(policy.read_bytes(), b'{"ena')
        self.rollback()
        self.assertFalse(policy.exists())

    def test_zero_byte_new_file_after_failed_first_write_is_tracked(self):
        unit = self.root / "candidate.service"
        with mock.patch.object(installer.os, "write", side_effect=OSError("injected first write")):
            with self.assertRaises(OSError):
                installer.install_file(self.host, unit, b"[Service]\n", self.created)
        self.assertEqual(unit.stat().st_size, 0)
        self.rollback()
        self.assertFalse(unit.exists())

    def test_failed_migration_temp_fsync_retains_intent_and_cleans_only_its_temp(self):
        with mock.patch.object(installer.os, "fsync", side_effect=OSError("injected migration fsync")):
            with self.assertRaisesRegex(OSError, "migration fsync"):
                self.migrate()
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(len(self.migrated), 1)
        self.assertEqual(len(self.migrated[0]["temporary"]), 1)
        temp = self.target.with_name(self.target.name + ".artifact-v3-migration")
        self.assertEqual(temp.read_bytes(), self.new)
        self.rollback()
        self.assertFalse(temp.exists())
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_target_change_during_rollback_staging_is_not_overwritten(self):
        self.migrate()

        def change(_):
            rollback = self.target.with_name(self.target.name + ".artifact-v3-rollback")
            if rollback.exists():
                self.target.write_bytes(b"owner-changed-during-rollback\n")

        self.host.on_sync = change
        with self.assertRaisesRegex(installer.Blocked, "ROLLBACK_TARGET_CHANGED"):
            self.rollback()
        self.host.on_sync = None
        self.assertEqual(self.target.read_bytes(), b"owner-changed-during-rollback\n")
        self.assertEqual(self.backup.read_bytes(), self.old)

    def test_unknown_new_artifact_blocks_rollback_before_any_backup_cleanup(self):
        self.migrate()
        artifact = self.root / "installed-adapter.py"
        installer.install_file(self.host, artifact, b"reviewed-source\n", self.created)
        artifact.write_bytes(b"unknown-source\n")
        with self.assertRaisesRegex(installer.Blocked, "ROLLBACK_FILE_CHANGED"):
            self.rollback()
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertEqual(self.backup.read_bytes(), self.old)
        self.assertEqual(artifact.read_bytes(), b"unknown-source\n")

    def test_foreign_migration_intent_is_never_overwritten_or_removed(self):
        intent = self.target.with_name(self.target.name + ".artifact-v3-migration")
        intent.write_bytes(b"independent-migration-intent\n")
        intent.chmod(0o600)
        with self.assertRaises(FileExistsError):
            self.migrate()
        self.rollback()
        self.assertEqual(intent.read_bytes(), b"independent-migration-intent\n")
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_target_change_after_staging_is_cas_blocked_without_overwrite(self):
        def change(_):
            self.target.write_bytes(b"owner-change-during-copy\n")
        self.host.on_sync = change
        with self.assertRaisesRegex(installer.Blocked, "LEGACY_CHANGED_DURING_INSTALL"):
            self.migrate()
        self.host.on_sync = None
        self.assertEqual(self.target.read_bytes(), b"owner-change-during-copy\n")
        with self.assertRaises(installer.Blocked):
            self.rollback()
        self.assertEqual(self.backup.read_bytes(), self.old)

    def test_unrecognized_rollback_intent_preserves_backup_and_new_binary(self):
        self.migrate()
        intent = self.target.with_name(self.target.name + ".artifact-v3-rollback")
        intent.write_bytes(b"another-owner-rollback\n")
        intent.chmod(0o600)
        with self.assertRaises(FileExistsError):
            self.rollback()
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertEqual(self.backup.read_bytes(), self.old)
        self.assertEqual(intent.read_bytes(), b"another-owner-rollback\n")

    def test_existing_identical_install_is_not_newly_owned_by_rollback(self):
        existing = self.root / "preexisting.py"
        existing.write_bytes(b"already-installed\n")
        existing.chmod(0o644)
        before = len(self.created)
        installer.install_file(self.host, existing, b"already-installed\n", self.created)
        self.assertEqual(len(self.created), before)
        self.rollback()
        self.assertEqual(existing.read_bytes(), b"already-installed\n")

    def test_existing_private_source_is_not_mistaken_for_signer_readable_install(self):
        file = self.root / "source.mjs"
        file.write_bytes(self.new)
        file.chmod(0o600)
        with self.assertRaisesRegex(installer.Blocked, "MODE_UNEXPECTED"):
            installer.install_file(self.host, file, self.new, self.created)
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        file.chmod(0o644)
        with self.assertRaisesRegex(installer.Blocked, "MODE_UNEXPECTED"):
            installer.install_file(self.host, file, self.new, self.created, mode=0o600, backup=True)

    def test_existing_private_directory_cannot_hide_signer_sources_or_acknowledgments(self):
        folder = self.root / "existing"
        folder.mkdir(mode=0o700)
        with self.assertRaisesRegex(installer.Blocked, "NOT_READABLE_BY_SIGNER"):
            installer.make_dir(self.host, folder, uid=os.geteuid())
        self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700)
        installer.make_dir(self.host, folder, uid=os.geteuid(), allow_private_existing=True)
        folder.chmod(0o755)
        installer.make_dir(self.host, folder, uid=os.geteuid())

    def test_hardlinked_or_symlinked_created_artifact_is_never_removed(self):
        for kind in ("hardlink", "symlink"):
            with self.subTest(kind=kind):
                records = []
                file = self.root / (kind + ".py")
                installer.install_file(self.host, file, b"new-source\n", records)
                alias = self.root / (kind + "-alias.py")
                if kind == "hardlink":
                    os.link(file, alias)
                else:
                    file.rename(alias)
                    file.symlink_to(alias)
                with self.assertRaises((installer.Blocked, OSError)):
                    installer.rollback_installation(self.host, [], records)
                self.assertTrue(file.exists())
                self.assertEqual(alias.read_bytes(), b"new-source\n")

    def test_unknown_fifo_is_rejected_without_waiting_for_a_writer(self):
        fifo = self.root / "unexpected-fifo"
        os.mkfifo(fifo, 0o600)
        code = """
import importlib.util, pathlib, sys, types
spec = importlib.util.spec_from_file_location('installer', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
host = types.SimpleNamespace(root_parents=lambda file: None)
try:
    module.file_snapshot(host, pathlib.Path(sys.argv[2]), 4096)
except module.Blocked as error:
    assert str(error) == 'V3_INSTALL_FILE_UNTRUSTED'
    print('FIFO_REJECTED')
else:
    raise AssertionError('a FIFO cannot be a migration file')
"""
        child = subprocess.run([sys.executable, "-I", "-S", "-c", code, str(SOURCE), str(fifo)],
                               capture_output=True, text=True, timeout=3, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(child.stdout.strip(), "FIFO_REJECTED")
        self.assertTrue(stat.S_ISFIFO(fifo.stat().st_mode))


if __name__ == "__main__":
    unittest.main()
