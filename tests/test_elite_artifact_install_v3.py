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
        return st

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

    def test_exact_compatible_legacy_source_is_planned_without_mutation(self):
        source = "scripts/production/owner_elite_release.py"
        with mock.patch.object(installer, "LEGACY_FILES", {str(self.target): source}), \
             mock.patch.object(installer, "LEGACY_PINS", {source: "f" * 64}), \
             mock.patch.object(installer, "LEGACY_COMPATIBLE_PINS", {source: (installer.sha(self.old),)}):
            plan = installer.migration_plan(self.host, {source: self.new})
        self.assertEqual(plan, [(self.target, self.old, self.new)])
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o755)

    def test_compatible_digest_cannot_authorize_another_legacy_path(self):
        source = "scripts/production/owner_elite_release.py"
        other = "scripts/production/owner_elite_auto_release.py"
        with mock.patch.object(installer, "LEGACY_FILES", {str(self.target): source}), \
             mock.patch.object(installer, "LEGACY_PINS", {source: "f" * 64}), \
             mock.patch.object(installer, "LEGACY_COMPATIBLE_PINS", {other: (installer.sha(self.old),)}):
            with self.assertRaisesRegex(installer.Blocked, "V3_UNKNOWN_LEGACY_SOURCE"):
                installer.migration_plan(self.host, {source: self.new})
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_modified_compatible_source_is_refused_without_replacement(self):
        source = "scripts/production/owner_elite_release.py"
        modified = self.old + b"independent owner modification\n"
        self.target.write_bytes(modified)
        with mock.patch.object(installer, "LEGACY_FILES", {str(self.target): source}), \
             mock.patch.object(installer, "LEGACY_PINS", {source: "f" * 64}), \
             mock.patch.object(installer, "LEGACY_COMPATIBLE_PINS", {source: (installer.sha(self.old),)}):
            with self.assertRaisesRegex(installer.Blocked, "V3_UNKNOWN_LEGACY_SOURCE"):
                installer.migration_plan(self.host, {source: self.new})
        self.assertEqual(self.target.read_bytes(), modified)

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


@unittest.skipUnless(os.name == "posix" and hasattr(os, "O_NOFOLLOW")
                     and Path("/usr/bin/git").is_file(), "Linux owner installer with Git")
class SourceRepositoryBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="kmj-v3-source-bootstrap-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.folder = self.root / "private-source"
        self.host = FixtureHost(self.root)
        self.calls = []
        self.environment = {"PATH": "/usr/bin:/bin", "HOME": str(self.root), "LC_ALL": "C",
                            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
                            "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1"}

    def run_git(self, arguments, data=None):
        result = subprocess.run(["/usr/bin/git", *arguments], input=data,
                                capture_output=True, text=True, check=False,
                                cwd=self.root, env=self.environment, timeout=5)
        installer.need(result.returncode == 0, "V3_INSTALL_COMMAND_FAILED")
        return result.returncode, result.stdout.strip()

    def local_command(self, *arguments, **_):
        # Only the fixed nonroot command is translated to this disposable UID.
        self.assertEqual(arguments[:6], ("/usr/sbin/runuser", "-u", "kmjsigner",
                                        "--", "/usr/bin/env", "-i"))
        at = arguments.index("/usr/bin/git")
        self.assertEqual(set(arguments[6:at]), {
            "PATH=/usr/bin:/bin", "HOME=" + str(installer.SIGNER_HOME), "LC_ALL=C",
            "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
            "GIT_OPTIONAL_LOCKS=0", "GIT_NO_REPLACE_OBJECTS=1"})
        self.assertEqual(arguments[at + 1:at + 6], (
            "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"))
        self.calls.append(arguments[at + 1:])
        return self.run_git(list(arguments[at + 1:]))

    def prepare(self):
        with mock.patch.object(installer, "command", self.local_command):
            installer.prepare_source_repository(self.host, self.folder, os.geteuid())

    def test_fresh_repository_is_initialized_and_verified_as_actual_bare_git(self):
        self.prepare()
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)
        self.assertEqual(len(self.calls), 2)
        self.assertIn("--template=", self.calls[0])
        self.assertEqual(self.calls[1][-2:], ("rev-parse", "--is-bare-repository"))
        self.assertEqual(self.run_git(["--git-dir=" + str(self.folder), "rev-parse",
                                      "--is-bare-repository"])[1], "true")
        self.assertFalse((self.folder / "hooks").exists())

    def test_interrupted_init_after_mkdir_retries_only_the_empty_owned_directory(self):
        with mock.patch.object(installer, "command", side_effect=OSError("interrupted init")):
            with self.assertRaisesRegex(OSError, "interrupted init"):
                installer.prepare_source_repository(self.host, self.folder, os.geteuid())
        self.assertTrue(self.folder.is_dir())
        self.assertEqual(list(self.folder.iterdir()), [])
        original_inode = self.folder.stat().st_ino
        self.prepare()
        self.assertEqual(self.folder.stat().st_ino, original_inode)
        self.assertEqual(len(self.calls), 2)
        self.assertTrue((self.folder / "config").is_file())

    def test_initialization_keeps_metadata_private_under_a_permissive_owner_umask(self):
        previous = os.umask(0)
        try:
            self.prepare()
            for name in ("config", "HEAD"):
                self.assertEqual(self.folder.joinpath(name).stat().st_mode & 0o077, 0)
            self.assertEqual(os.umask(0), 0, "the installer's prior umask is restored")
        finally:
            os.umask(previous)

    def test_partial_initialization_is_preserved_and_never_blindly_reinitialized(self):
        partial = b"[core]\n\trepositoryformatversion ="
        def interrupted(*_args, **_kwargs):
            (self.folder / "config").write_bytes(partial)
            raise OSError("interrupted partial init")
        with mock.patch.object(installer, "command", interrupted):
            with self.assertRaisesRegex(OSError, "interrupted partial init"):
                installer.prepare_source_repository(self.host, self.folder, os.geteuid())
        with mock.patch.object(installer, "command") as command:
            with self.assertRaisesRegex(installer.Blocked, "CONFIG_UNTRUSTED"):
                installer.prepare_source_repository(self.host, self.folder, os.geteuid())
            command.assert_not_called()
        self.assertEqual((self.folder / "config").read_bytes(), partial)
        self.assertEqual(list(self.folder.iterdir()), [self.folder / "config"])

    def test_reused_valid_repository_preserves_commit_objects_and_refs_without_reinit(self):
        self.prepare()
        prefix = ["--git-dir=" + str(self.folder)]
        tree = self.run_git([*prefix, "mktree"], "")[1]
        commit = self.run_git([*prefix, "-c", "user.name=Fixture", "-c",
                               "user.email=fixture@example.invalid", "commit-tree", tree,
                               "-m", "retained source fixture"])[1]
        self.run_git([*prefix, "update-ref", "refs/heads/main", commit])
        self.run_git([*prefix, "pack-refs", "--all"])
        before = {str(file.relative_to(self.folder)): file.read_bytes()
                  for file in self.folder.rglob("*") if file.is_file()}
        self.calls.clear()
        self.prepare()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0][-2:], ("rev-parse", "--is-bare-repository"))
        after = {str(file.relative_to(self.folder)): file.read_bytes()
                 for file in self.folder.rglob("*") if file.is_file()}
        self.assertEqual(after, before)
        self.assertEqual(self.run_git([*prefix, "rev-parse", "refs/heads/main"])[1], commit)

    def test_unknown_config_is_rejected_before_any_git_command(self):
        self.prepare()
        file = self.folder / "config"
        original = file.read_bytes()
        for raw in (original.replace(b"bare = true", b"bare = false"),
                    original + b"[include]\n\tpath = /untrusted/config\n",
                    original + b"[core]\n\tfsmonitor = /untrusted/command\n"):
            with self.subTest(config=raw), mock.patch.object(installer, "command") as command:
                file.write_bytes(raw)
                with self.assertRaisesRegex(installer.Blocked, "CONFIG_UNTRUSTED"):
                    installer.prepare_source_repository(self.host, self.folder, os.geteuid())
                command.assert_not_called()
                self.assertEqual(file.read_bytes(), raw)
        file.write_bytes(original)

    def test_hooks_alternates_and_graph_redirects_are_rejected_without_removal(self):
        self.prepare()
        for name in ("hooks", "commondir", "gitdir", "shallow", "info/grafts",
                     "objects/info/alternates", "objects/info/http-alternates"):
            with self.subTest(path=name), mock.patch.object(installer, "command") as command:
                file = self.folder / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.symlink_to(self.root / "unknown-owner-file")
                with self.assertRaisesRegex(installer.Blocked, "LOCAL_OVERRIDE"):
                    installer.prepare_source_repository(self.host, self.folder, os.geteuid())
                command.assert_not_called()
                self.assertTrue(file.is_symlink())
                file.unlink()

    def test_valid_config_alone_cannot_prove_a_real_bare_repository(self):
        self.prepare()
        (self.folder / "HEAD").write_text("invalid Git HEAD\n")
        self.calls.clear()
        with self.assertRaisesRegex(installer.Blocked, "COMMAND_FAILED"):
            self.prepare()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0][-2:], ("rev-parse", "--is-bare-repository"))
        self.assertEqual((self.folder / "HEAD").read_text(), "invalid Git HEAD\n")

    def test_repository_metadata_changed_during_bare_probe_is_rejected(self):
        self.prepare()
        def changed(*arguments, **kwargs):
            result = self.local_command(*arguments, **kwargs)
            (self.folder / "HEAD").write_text("ref: refs/heads/independent-owner-change\n")
            return result
        with mock.patch.object(installer, "command", changed):
            with self.assertRaisesRegex(installer.Blocked, "METADATA_CHANGED"):
                installer.prepare_source_repository(self.host, self.folder, os.geteuid())


if __name__ == "__main__":
    unittest.main()
