"""Disposable config transaction tests; never use the installed agent config."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "capacity", ROOT / "owner_enable_elite_dev_worktree_capacity.py")
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)


@unittest.skipUnless(os.name == "posix", "POSIX private configuration")
class CapacityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.config = self.root / "agent.json"
        self.cfg = {"id": "kmj-codebridge-elite", "stateDir": str(self.state),
                    "projects": [{"id": "kmj-codebridge", "writable": True}],
                    "other": {"preserve": "fixture"}}
        self.original = json.dumps(self.cfg).encode()
        self.config.write_bytes(self.original)
        self.config.chmod(0o600)

    def validate(self, cfg):
        self.assertIs(cfg["eliteDevExtraWorktrees"], True)

    def apply(self, validate=None):
        return c.apply_offline(self.config, self.state, validate or self.validate,
                               lambda: None)

    def test_only_setting_changes_and_private_backup_preserved(self):
        result = self.apply()
        self.assertEqual(result["state"], "CONFIGURED_EIGHT")
        self.assertEqual(json.loads(self.config.read_bytes()),
                         {**self.cfg, "eliteDevExtraWorktrees": True})
        backup = self.root / result["privateBackup"] / "agent.original.json"
        self.assertEqual(backup.read_bytes(), self.original)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.state / "agent.lock.mutation").exists())
        self.assertEqual(self.apply()["state"], "ALREADY_CONFIGURED")

    def test_schema_failure_or_wrong_scope_does_not_change_file(self):
        def deny(cfg):
            raise ValueError("schema rejects")
        with self.assertRaisesRegex(ValueError, "schema rejects"):
            self.apply(deny)
        self.assertEqual(self.config.read_bytes(), self.original)
        with self.assertRaisesRegex(ValueError, "SCOPE_INVALID"):
            c.candidate(json.dumps({**self.cfg, "id": "other"}))

    def test_existing_guard_or_agent_lock_not_removed(self):
        guard = self.state / "agent.lock.mutation"
        guard.mkdir(mode=0o700)
        with self.assertRaises(FileExistsError):
            self.apply()
        self.assertTrue(guard.exists())
        self.assertEqual(self.config.read_bytes(), self.original)
        guard.rmdir()
        (self.state / "agent.lock").write_text("present")
        with self.assertRaisesRegex(ValueError, "AGENT_LOCK_PRESENT"):
            self.apply()

    def test_post_write_uncertainty_retains_backup_and_guard(self):
        calls = 0
        def validate(cfg):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise ValueError("post-write uncertainty")
        with self.assertRaisesRegex(ValueError, "post-write uncertainty"):
            self.apply(validate)
        self.assertTrue((self.state / "agent.lock.mutation").is_dir())
        stage, = self.root.glob(".dev-capacity-eight-*")
        self.assertEqual((stage / "agent.original.json").read_bytes(), self.original)


if __name__ == "__main__":
    unittest.main()
