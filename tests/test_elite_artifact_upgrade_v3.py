"""Real file and flock repair transactions; no production service operations."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "artifact_upgrade", ROOT / "scripts/production/owner_upgrade_elite_artifact_release_v3.py")
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class FixtureHost:
    """Only systemd and the external gateway are simulated, never file writes."""
    def __init__(self, root):
        self.target = root / "controller.py"
        self.lock = root / "artifact-v3.lock"
        self.target.write_bytes(b"old reviewed controller\n")
        self.target.chmod(0o644)
        self.lock.touch(mode=0o600)
        self.guard = root / "policy.json"
        self.guard.write_bytes(b'{"standingPolicy":"unchanged"}\n')
        self.guard.chmod(0o644)
        self.state = root / "state.json"
        self.state.write_bytes(b'{"phase":"feed_ready","sequence":63}\n')
        self.state.chmod(0o600)
        self.successor = b"new reviewed controller\n"
        self.timer_active = True
        self.timer_enabled = "enabled"
        self.service_active = False
        self.service_job = False
        self.gateway = (62, "a" * 40, 820464, "/fixed/runtime")
        self.events = []
        self.on_stop = None
        self.on_verify = None

    def plan(self):
        u.need(not self.service_active and not self.service_job, "V3_UPGRADE_SERVICE_BUSY")
        target = u.snapshot(self.target)
        u.need(target["data"] in (b"old reviewed controller\n", self.successor),
               "V3_UPGRADE_CONTROLLER_UNEXPECTED")
        return {"target": target, "new": self.successor,
                "guards": {self.guard: u.snapshot(self.guard), self.state: u.snapshot(self.state, private=True)},
                "gateway": self.gateway, "timerActive": self.timer_active,
                "timerEnabled": self.timer_enabled}

    def verify(self, plan, target, paused):
        if self.on_verify:
            self.on_verify()
        u.need(not self.service_active and not self.service_job, "V3_UPGRADE_SERVICE_BUSY")
        u.need(u.snapshot(self.target) == target, "V3_UPGRADE_TARGET_CHANGED")
        u.need(all(u.snapshot(p, private=p == self.state) == s for p, s in plan["guards"].items())
               and self.gateway == plan["gateway"], "V3_UPGRADE_GUARDS_CHANGED")
        u.need(self.timer_enabled == plan["timerEnabled"]
               and self.timer_active == (False if paused else plan["timerActive"]),
               "V3_UPGRADE_TIMER_CHANGED")

    def stop_timer(self):
        self.events.append("stop_timer")
        self.timer_active = False
        if self.on_stop:
            self.on_stop()

    def restore_timer(self, plan):
        if plan["timerActive"]:
            self.events.append("start_timer")
            self.timer_active = True


@unittest.skipUnless(sys.platform == "linux", "Linux owner controller upgrade")
class UpgradeTransactionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="v3-upgrade-test-", dir=ROOT)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.host = FixtureHost(self.root)

    def test_apply_replaces_only_controller_and_preserves_guard_files_and_lock_inode(self):
        before = {p.name: (p.read_bytes(), p.stat().st_ino) for p in self.root.iterdir()}
        result = u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(result["status"], "APPLIED")
        self.assertEqual(self.host.target.read_bytes(), b"new reviewed controller\n")
        self.assertEqual(stat.S_IMODE(self.host.target.stat().st_mode), 0o644)
        for path in (self.host.guard, self.host.state, self.host.lock):
            self.assertEqual((path.read_bytes(), path.stat().st_ino), before[path.name])
        self.assertEqual(self.host.events, ["stop_timer", "start_timer"])
        self.assertTrue(self.host.timer_active)
        self.assertEqual(self.host.timer_enabled, "enabled")
        backup = Path(result["backup"])
        self.assertEqual(backup.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)

    def test_dry_run_does_not_create_files_or_touch_systemd(self):
        before = {p.name: (p.read_bytes(), p.stat().st_ino) for p in self.root.iterdir()}
        result = u.upgrade_transaction(self.host)
        self.assertEqual(result["status"], "DRY_RUN")
        self.assertEqual({p.name: (p.read_bytes(), p.stat().st_ino) for p in self.root.iterdir()}, before)
        self.assertEqual(self.host.events, [])

    def test_already_new_never_guesses_or_changes_timer_state(self):
        self.host.target.write_bytes(self.host.successor)
        self.host.timer_active = False
        result = u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(result["status"], "ALREADY_INSTALLED")
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, [])
        self.assertEqual(len(list(self.root.iterdir())), 4)

    def test_previously_inactive_disabled_timer_stays_inactive_disabled(self):
        self.host.timer_active = False
        self.host.timer_enabled = "disabled"
        self.assertEqual(u.upgrade_transaction(self.host, apply=True)["status"], "APPLIED")
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.timer_enabled, "disabled")
        self.assertEqual(self.host.events, [])

    def test_busy_or_queued_release_is_never_stopped(self):
        for field in ("service_active", "service_job"):
            setattr(self.host, field, True)
            with self.subTest(field=field), self.assertRaisesRegex(u.Blocked, "SERVICE_BUSY"):
                u.upgrade_transaction(self.host, apply=True)
            setattr(self.host, field, False)
        self.assertEqual(self.host.events, [])
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")

    def test_unknown_controller_fails_before_stopping_timer(self):
        self.host.target.write_bytes(b"independent owner change\n")
        with self.assertRaisesRegex(u.Blocked, "CONTROLLER_UNEXPECTED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(self.host.events, [])
        self.assertEqual(self.host.target.read_bytes(), b"independent owner change\n")

    def test_changed_policy_during_quiescence_is_not_overwritten(self):
        self.host.on_stop = lambda: self.host.guard.write_bytes(b"owner revoked policy\n")
        with self.assertRaisesRegex(u.Blocked, "GUARDS_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(self.host.guard.read_bytes(), b"owner revoked policy\n")
        self.assertFalse(self.host.timer_active)

    def test_lock_replaced_while_timer_stops_is_not_adopted_or_removed(self):
        original = self.root / "original.lock"
        def replace():
            self.host.lock.rename(original)
            self.host.lock.touch(mode=0o600)
        self.host.on_stop = replace
        with self.assertRaisesRegex(u.Blocked, "LOCK_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(original.exists())
        self.assertTrue(self.host.lock.exists())
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertFalse(self.host.timer_active)

    def test_real_other_process_flock_blocks_without_recreating_lock(self):
        before = self.host.lock.stat().st_ino
        child = subprocess.Popen([sys.executable, "-I", "-B", "-c",
            "import fcntl,sys; f=open(sys.argv[1],'r+'); fcntl.flock(f,fcntl.LOCK_EX); print('READY',flush=True); sys.stdin.read(1)",
            str(self.host.lock)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), "READY")
            with self.assertRaisesRegex(u.Blocked, "ANOTHER_TICK_ACTIVE"):
                u.upgrade_transaction(self.host, apply=True)
        finally:
            child.communicate("x", timeout=5)
        self.assertEqual(self.host.lock.stat().st_ino, before)
        self.assertEqual(self.host.events, [])

    def test_failure_after_replace_restores_predecessor_and_timer(self):
        real_sync = u.sync_directory
        fired = False
        def fail_once(folder):
            nonlocal fired
            if folder == self.host.target.parent and self.host.target.read_bytes() == self.host.successor and not fired:
                fired = True
                raise OSError("injected post-replace fsync")
            real_sync(folder)
        with patch.object(u, "sync_directory", fail_once), self.assertRaisesRegex(OSError, "post-replace"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(fired)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertTrue(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer", "start_timer"])

    def test_foreign_replacement_after_commit_is_never_rolled_back(self):
        real_sync = u.sync_directory
        changed = False
        def substitute(folder):
            nonlocal changed
            if folder == self.host.target.parent and self.host.target.read_bytes() == self.host.successor and not changed:
                changed = True
                foreign = self.root / "foreign.py"
                foreign.write_bytes(self.host.successor)
                foreign.chmod(0o644)
                os.replace(foreign, self.host.target)
                raise OSError("injected owner replacement")
            real_sync(folder)
        with patch.object(u, "sync_directory", substitute), self.assertRaisesRegex(u.Blocked, "RECOVERY_TARGET_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(changed)
        self.assertEqual(self.host.target.read_bytes(), self.host.successor)
        self.assertFalse(self.host.timer_active)
        backups = list(self.root.glob(".v3-gateway-lock-upgrade-*/controller.original.py"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), b"old reviewed controller\n")

    def test_short_actual_writes_complete_both_staged_files(self):
        real_write = os.write
        written = []
        def short_write(fd, raw):
            count = real_write(fd, raw[:3])
            written.append(count)
            return count
        with patch.object(u.os, "write", short_write):
            result = u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(result["status"], "APPLIED")
        self.assertGreater(len(written), 2)
        self.assertTrue(all(0 < count <= 3 for count in written))
        self.assertEqual(self.host.target.read_bytes(), b"new reviewed controller\n")
        self.assertEqual(Path(result["backup"]).read_bytes(), b"old reviewed controller\n")
        self.assertTrue(self.host.timer_active)

    def test_partial_staged_write_failure_never_replaces_controller(self):
        real_write = os.write
        before = u.snapshot(self.host.target)
        lock_before = u.snapshot(self.host.lock, private=True, empty=True)
        for filename in ("controller.original.py", "controller.pending.py"):
            with self.subTest(filename=filename):
                staged = None
                writes = 0
                def fail_after_prefix(fd, raw):
                    nonlocal staged, writes
                    path = Path(os.readlink(f"/proc/self/fd/{fd}"))
                    if path.name != filename:
                        return real_write(fd, raw)
                    staged = path
                    writes += 1
                    if writes == 1:
                        return real_write(fd, raw[:4])
                    raise OSError("injected partial staged write")
                with patch.object(u.os, "write", fail_after_prefix), \
                     self.assertRaisesRegex(OSError, "partial staged write"):
                    u.upgrade_transaction(self.host, apply=True)
                self.assertEqual(writes, 2)
                expected_prefix = b"old " if filename == "controller.original.py" else b"new "
                self.assertEqual(staged.read_bytes(), expected_prefix)
                self.assertEqual(u.snapshot(self.host.target), before)
                self.assertEqual(u.snapshot(self.host.lock, private=True, empty=True), lock_before)
                self.assertTrue(self.host.timer_active)

    def test_staged_file_fsync_failure_preserves_original_and_timer(self):
        real_fsync = os.fsync
        before = u.snapshot(self.host.target)
        for filename in ("controller.original.py", "controller.pending.py"):
            with self.subTest(filename=filename):
                staged = None
                def fail_file(fd):
                    nonlocal staged
                    path = Path(os.readlink(f"/proc/self/fd/{fd}"))
                    if stat.S_ISREG(os.fstat(fd).st_mode) and path.name == filename:
                        staged = path
                        raise OSError("injected staged file fsync")
                    real_fsync(fd)
                with patch.object(u.os, "fsync", fail_file), \
                     self.assertRaisesRegex(OSError, "staged file fsync"):
                    u.upgrade_transaction(self.host, apply=True)
                expected = (b"old reviewed controller\n" if filename == "controller.original.py"
                            else b"new reviewed controller\n")
                self.assertEqual(staged.read_bytes(), expected)
                self.assertEqual(u.snapshot(self.host.target), before)
                self.assertTrue(self.host.timer_active)

    def test_staging_directory_fsync_failures_precede_controller_replacement(self):
        real_sync = u.sync_directory
        before = u.snapshot(self.host.target)
        for boundary in ("stage-parent", "backup-directory", "pending-directory"):
            with self.subTest(boundary=boundary):
                fired = False
                def fail_stage(folder):
                    nonlocal fired
                    is_stage = folder.name.startswith(".v3-gateway-lock-upgrade-")
                    selected = ((boundary == "stage-parent" and folder == self.host.target.parent)
                                or (boundary == "backup-directory" and is_stage
                                    and (folder / "controller.original.py").exists()
                                    and not (folder / "controller.pending.py").exists())
                                or (boundary == "pending-directory" and is_stage
                                    and (folder / "controller.pending.py").exists()))
                    if selected and not fired:
                        fired = True
                        raise OSError("injected staging directory fsync")
                    real_sync(folder)
                with patch.object(u, "sync_directory", fail_stage), \
                     self.assertRaisesRegex(OSError, "staging directory fsync"):
                    u.upgrade_transaction(self.host, apply=True)
                self.assertTrue(fired)
                self.assertEqual(u.snapshot(self.host.target), before)
                self.assertTrue(self.host.timer_active)

    def test_postflight_state_change_restores_controller_but_keeps_timer_stopped(self):
        changed = False
        owner_state = b'{"phase":"blocked","ownerChange":true}\n'
        def change_state():
            nonlocal changed
            if not changed and self.host.target.read_bytes() == self.host.successor:
                changed = True
                self.host.state.write_bytes(owner_state)
        self.host.on_verify = change_state
        with self.assertRaisesRegex(u.Blocked, "GUARDS_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(changed)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(self.host.state.read_bytes(), owner_state)
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer"])

    def test_postflight_gateway_change_is_preserved_and_timer_stays_stopped(self):
        changed = False
        independent_gateway = (63, "b" * 40, 820465, "/different/runtime")
        def change_gateway():
            nonlocal changed
            if not changed and self.host.target.read_bytes() == self.host.successor:
                changed = True
                self.host.gateway = independent_gateway
        self.host.on_verify = change_gateway
        with self.assertRaisesRegex(u.Blocked, "GUARDS_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(changed)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(self.host.gateway, independent_gateway)
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer"])

    def test_hardlinked_persistent_lock_is_not_repaired_or_removed(self):
        alias = self.root / "lock-alias"
        os.link(self.host.lock, alias)
        before = self.host.lock.lstat()
        with self.assertRaisesRegex(u.Blocked, "FILE_UNTRUSTED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertEqual(self.host.lock.lstat().st_ino, before.st_ino)
        self.assertEqual(alias.lstat().st_ino, before.st_ino)
        self.assertEqual(self.host.lock.lstat().st_nlink, 2)
        self.assertEqual(self.host.events, [])
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")

    def test_symlink_persistent_lock_is_not_followed_or_removed(self):
        saved = self.root / "original.lock"
        self.host.lock.rename(saved)
        before = saved.lstat()
        self.host.lock.symlink_to(saved)
        with self.assertRaises(OSError):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(self.host.lock.is_symlink())
        self.assertEqual(os.readlink(self.host.lock), str(saved))
        self.assertEqual(saved.lstat().st_ino, before.st_ino)
        self.assertEqual(self.host.events, [])
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")

    def test_nonprivate_or_executable_persistent_lock_is_never_chmodded(self):
        inode = self.host.lock.lstat().st_ino
        for mode in (0o644, 0o640, 0o604, 0o700):
            with self.subTest(mode=oct(mode)):
                self.host.lock.chmod(mode)
                with self.assertRaisesRegex(u.Blocked, "(?:FILE|LOCK)_UNTRUSTED"):
                    u.upgrade_transaction(self.host, apply=True)
                self.assertEqual(self.host.lock.lstat().st_ino, inode)
                self.assertEqual(stat.S_IMODE(self.host.lock.lstat().st_mode), mode)
                self.assertEqual(self.host.events, [])
                self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")

    def test_lock_path_replacement_during_initial_readback_is_detected(self):
        real_lstat = os.lstat
        saved = self.root / "original.lock"
        original_inode = self.host.lock.stat().st_ino
        changed = False
        def replace_before_readback(path, *args, **kwargs):
            nonlocal changed
            if Path(path) == self.host.lock and not changed:
                changed = True
                self.host.lock.rename(saved)
                self.host.lock.touch(mode=0o600)
            return real_lstat(path, *args, **kwargs)
        with patch.object(u.os, "lstat", replace_before_readback), \
             self.assertRaisesRegex(u.Blocked, "FILE_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(changed)
        self.assertEqual(saved.stat().st_ino, original_inode)
        self.assertNotEqual(self.host.lock.stat().st_ino, original_inode)
        self.assertEqual(self.host.events, [])

    def test_lock_substitution_between_snapshot_and_flock_is_not_adopted(self):
        real_open = os.open
        saved = self.root / "original.lock"
        original_inode = self.host.lock.stat().st_ino
        changed = False
        def replace_before_open(path, flags, *args, **kwargs):
            nonlocal changed
            if Path(path) == self.host.lock and flags & os.O_RDWR and not changed:
                changed = True
                self.host.lock.rename(saved)
                self.host.lock.touch(mode=0o600)
            return real_open(path, flags, *args, **kwargs)
        with patch.object(u.os, "open", replace_before_open), \
             self.assertRaisesRegex(u.Blocked, "LOCK_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(changed)
        self.assertEqual(saved.stat().st_ino, original_inode)
        self.assertNotEqual(self.host.lock.stat().st_ino, original_inode)
        self.assertEqual(self.host.events, [])

    def test_safe_rollback_restores_exact_old_mode(self):
        self.host.target.chmod(0o750)
        real_sync = u.sync_directory
        failed = False
        def fail_post_replace(folder):
            nonlocal failed
            if folder == self.host.target.parent and self.host.target.read_bytes() == self.host.successor and not failed:
                failed = True
                raise OSError("injected mode-preserving rollback")
            real_sync(folder)
        with patch.object(u, "sync_directory", fail_post_replace), \
             self.assertRaisesRegex(OSError, "mode-preserving rollback"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(failed)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(stat.S_IMODE(self.host.target.lstat().st_mode), 0o750)
        self.assertEqual(self.host.target.lstat().st_nlink, 1)
        self.assertTrue(self.host.timer_active)

    def test_independent_target_before_commit_is_never_replaced(self):
        real_sync = u.sync_directory
        independent = b"independent reviewed owner controller\n"
        foreign_inode = None
        def change_before_commit(folder):
            nonlocal foreign_inode
            if folder.name.startswith(".v3-gateway-lock-upgrade-") \
                    and (folder / "controller.pending.py").exists() and foreign_inode is None:
                foreign = self.root / "foreign.py"
                foreign.write_bytes(independent)
                foreign.chmod(0o644)
                foreign_inode = foreign.stat().st_ino
                os.replace(foreign, self.host.target)
            real_sync(folder)
        with patch.object(u, "sync_directory", change_before_commit), \
             self.assertRaisesRegex(u.Blocked, "RECOVERY_TARGET_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertIsNotNone(foreign_inode)
        self.assertEqual(self.host.target.stat().st_ino, foreign_inode)
        self.assertEqual(self.host.target.read_bytes(), independent)
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer"])

    def test_independent_target_during_rollback_is_never_replaced(self):
        real_sync = u.sync_directory
        failed = False
        foreign_inode = None
        def change_during_rollback(folder):
            nonlocal failed, foreign_inode
            if folder == self.host.target.parent and self.host.target.read_bytes() == self.host.successor and not failed:
                failed = True
                raise OSError("injected rollback start")
            if failed and folder.name.startswith(".v3-gateway-lock-upgrade-") \
                    and (folder / "controller.rollback.py").exists() and foreign_inode is None:
                foreign = self.root / "foreign.py"
                foreign.write_bytes(self.host.successor)
                foreign.chmod(0o644)
                foreign_inode = foreign.stat().st_ino
                os.replace(foreign, self.host.target)
            real_sync(folder)
        with patch.object(u, "sync_directory", change_during_rollback), \
             self.assertRaisesRegex(u.Blocked, "RECOVERY_TARGET_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(failed)
        self.assertIsNotNone(foreign_inode)
        self.assertEqual(self.host.target.stat().st_ino, foreign_inode)
        self.assertEqual(self.host.target.read_bytes(), self.host.successor)
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer"])

    def test_post_commit_source_directory_sync_failure_rolls_back_safely(self):
        real_sync = u.sync_directory
        lock_before = u.snapshot(self.host.lock, private=True, empty=True)
        failed = False
        def fail_after_pending_rename(folder):
            nonlocal failed
            if folder.name.startswith(".v3-gateway-lock-upgrade-") \
                    and not (folder / "controller.pending.py").exists() \
                    and self.host.target.read_bytes() == self.host.successor and not failed:
                failed = True
                self.assertEqual((folder / "controller.original.py").read_bytes(),
                                 b"old reviewed controller\n")
                raise OSError("injected post-commit source directory fsync")
            real_sync(folder)
        with patch.object(u, "sync_directory", fail_after_pending_rename), \
             self.assertRaisesRegex(OSError, "post-commit source directory fsync"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(failed)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(stat.S_IMODE(self.host.target.stat().st_mode), 0o644)
        self.assertEqual(u.snapshot(self.host.lock, private=True, empty=True), lock_before)
        self.assertTrue(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer", "start_timer"])
        backups = list(self.root.glob(".v3-gateway-lock-upgrade-*/controller.original.py"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), b"old reviewed controller\n")
        self.assertFalse((backups[0].parent / "controller.pending.py").exists())
        self.assertFalse((backups[0].parent / "controller.rollback.py").exists())

    def test_post_rollback_source_directory_sync_failure_keeps_timer_stopped(self):
        real_sync = u.sync_directory
        commit_failed = rollback_staged = rollback_sync_failed = False
        def fail_after_rollback_rename(folder):
            nonlocal commit_failed, rollback_staged, rollback_sync_failed
            if folder == self.host.target.parent \
                    and self.host.target.read_bytes() == self.host.successor and not commit_failed:
                commit_failed = True
                raise OSError("injected rollback trigger")
            if commit_failed and folder.name.startswith(".v3-gateway-lock-upgrade-"):
                if (folder / "controller.rollback.py").exists():
                    rollback_staged = True
                elif rollback_staged and self.host.target.read_bytes() == b"old reviewed controller\n":
                    rollback_sync_failed = True
                    raise OSError("injected post-rollback source directory fsync")
            real_sync(folder)
        with patch.object(u, "sync_directory", fail_after_rollback_rename), \
             self.assertRaisesRegex(OSError, "post-rollback source directory fsync"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(commit_failed and rollback_staged and rollback_sync_failed)
        self.assertEqual(self.host.target.read_bytes(), b"old reviewed controller\n")
        self.assertEqual(stat.S_IMODE(self.host.target.stat().st_mode), 0o644)
        self.assertFalse(self.host.timer_active)
        self.assertEqual(self.host.events, ["stop_timer"])
        backups = list(self.root.glob(".v3-gateway-lock-upgrade-*/controller.original.py"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), b"old reviewed controller\n")
        self.assertFalse((backups[0].parent / "controller.rollback.py").exists())


if __name__ == "__main__":
    unittest.main()
