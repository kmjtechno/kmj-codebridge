"""Exercise only disposable controller paths, never a real host."""
import importlib.util
import json
import os
import types
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(sys.platform == "linux", "Linux durable transaction")
class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.helper = load("owner_upgrade_elite_artifact_release_v3")
        self.core = load("elite_v3_supervisor_controller_transaction")
        builder = load("elite_v3_supervisor_successor_candidate")
        self.old = (ROOT / "owner_elite_artifact_release_v3.py").read_bytes()
        self.new = builder.build_candidate(
            self.old, (ROOT / "elite_supervisor_binding_v3.py").read_bytes())
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.target = Path(self.tmp.name) / "controller.py"
        self.target.write_bytes(self.old)
        self.target.chmod(0o644)
        self.before = self.helper.snapshot(self.target)

    def check(self, record):
        self.assertEqual(self.helper.snapshot(self.target), record)

    def run_transaction(self, check=None):
        return self.core.replace_controller(self.helper, self.target,
                                            self.before, self.new, check or self.check)

    def test_commit_and_durable_backup(self):
        result = self.run_transaction()
        self.assertEqual(result["state"], "REPLACEMENTS_VERIFIED")
        self.assertEqual(self.target.read_bytes(), self.new)
        self.assertEqual((result["backup"] / "controller.original.py").read_bytes(), self.old)
        self.assertTrue((result["backup"] / "prepared.json").is_file())
        self.assertTrue((result["backup"] / "committed.json").is_file())

    @unittest.skipUnless(os.geteuid() == 0, "root custody required by host recovery")
    def test_committed_recovery_checks_exact_journal_and_fence(self):
        migration = load("owner_upgrade_elite_v3_supervisor_observer")
        q = load("elite_v3_supervisor_migration_qualification")
        marker = b"V3_OWNER_ANCESTRY_MIGRATION\n"
        fence_path = self.target.parent / "single-flight.lock"
        fence = self.helper.exclusive(fence_path, marker, 0o600)
        result = self.run_transaction()
        host = types.SimpleNamespace(target=self.target, q=q)
        # Test files remain disposable, but every stage and file is real.
        with patch.object(self.helper, "strict_parents"):
            receipt = migration.committed_stage(
                self.helper, host, result["target"], fence, marker)
            self.assertEqual(receipt[0], result["backup"])
            terminal = result["backup"] / "committed.json"
            value = json.loads(terminal.read_bytes())
            value["identity"][1] += 1
            terminal.write_text(json.dumps(value))
            with self.assertRaisesRegex(migration.Blocked, "COMMIT_INVALID"):
                migration.committed_stage(
                    self.helper, host, result["target"], fence, marker)
            self.assertTrue(fence_path.exists())

    def test_known_replacement_failure_restores_original(self):
        failed = False

        def check(record):
            nonlocal failed
            self.check(record)
            if record["data"] == self.new and not failed:
                failed = True
                raise RuntimeError("one-time readback failure")

        result = self.run_transaction(check)
        self.assertEqual(result["state"], "ROLLED_BACK")
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertTrue((result["backup"] / "rolled-back.json").is_file())

    def test_lost_fence_leaves_backup_and_no_blind_rollback(self):
        def check(record):
            self.check(record)
            if record["data"] == self.new:
                raise RuntimeError("fence lost")

        with self.assertRaisesRegex(RuntimeError, "fence lost"):
            self.run_transaction(check)
        self.assertEqual(self.target.read_bytes(), self.new)
        stage, = self.target.parent.glob(".v3-supervisor-transaction-*")
        self.assertTrue((stage / "prepared.json").is_file())
        self.assertFalse((stage / "rolled-back.json").exists())

    def test_terminal_write_failure_never_retries_replacement(self):
        original = self.helper.exclusive

        def exclusive(path, raw, mode):
            if path.name == "committed.json":
                original(path, raw, mode)
                raise RuntimeError("uncertain terminal")
            return original(path, raw, mode)

        with patch.object(self.helper, "exclusive", side_effect=exclusive):
            with self.assertRaisesRegex(RuntimeError, "uncertain terminal"):
                self.run_transaction()
        self.assertEqual(self.target.read_bytes(), self.new)
        stage, = self.target.parent.glob(".v3-supervisor-transaction-*")
        self.assertTrue((stage / "committed.json").is_file())
        self.assertFalse((stage / "rolled-back.json").exists())

    def test_unknown_replacement_not_overwritten(self):
        def check(record):
            self.check(record)
            if record["data"] == self.new:
                independent = self.target.with_name("independent.py")
                independent.write_bytes(b"independent owner edit")
                independent.replace(self.target)
                raise RuntimeError("independent mutation")

        with self.assertRaisesRegex(self.core.Blocked, "RECOVERY_TARGET_CHANGED"):
            self.run_transaction(check)
        self.assertEqual(self.target.read_bytes(), b"independent owner edit")


if __name__ == "__main__":
    unittest.main()
