"""Unit-scoped replacement regression tests, no real systemd/agent operations."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"


def load(file):
    spec = importlib.util.spec_from_file_location(file, ROOT / (file + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


m = load("owner_replace_elite_dev_supervisor")
h = load("owner_upgrade_elite_artifact_release_v3")


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.target = self.root / "service"
        self.target.write_bytes(b"old")
        self.target.chmod(0o644)
        self.stage = self.root / "stage"
        self.stage.mkdir(mode=0o700)
        self.before = h.snapshot(self.target)

    def test_commit_and_known_failure_rollback(self):
        for fail in (False, True):
            with self.subTest(fail=fail):
                if fail:
                    self.setUp()
                calls = []
                def activate(data):
                    calls.append(data)
                    self.assertEqual(self.target.read_bytes(), data)
                    if data == b"new" and fail:
                        raise RuntimeError("activation failed")
                with patch.object(m, "TARGET", self.target):
                    result = m.replace_exact(h, self.before, self.stage, b"new",
                                             lambda: None, activate)
                self.assertEqual(result, "ROLLED_BACK" if fail else "UPDATED_DEV_SUPERVISOR_ONLY")
                self.assertEqual(self.target.read_bytes(), b"old" if fail else b"new")
                self.assertEqual(calls, [b"new", b"old"] if fail else [b"new"])
                self.assertTrue((self.stage / ("rolled-back.json" if fail else "committed.json")).is_file())

    def test_never_overwrites_independent_unit(self):
        def activate(_):
            other = self.root / "owner.service"
            other.write_bytes(b"owner")
            other.replace(self.target)
            raise RuntimeError("independent mutation")
        with patch.object(m, "TARGET", self.target):
            with self.assertRaisesRegex(m.Blocked, "ROLLBACK_PREIMAGE_CHANGED"):
                m.replace_exact(h, self.before, self.stage, b"new", lambda: None, activate)
        self.assertEqual(self.target.read_bytes(), b"owner")
        self.assertTrue((self.stage / "prepared.json").exists())

    def test_lost_drain_never_retries_or_rolls_back(self):
        lost = False
        def check():
            if lost:
                raise m.Blocked("DRAIN_LOST")
        def activate(_):
            nonlocal lost
            lost = True
            raise RuntimeError("drain gone")
        with patch.object(m, "TARGET", self.target):
            with self.assertRaisesRegex(m.Blocked, "DRAIN_LOST"):
                m.replace_exact(h, self.before, self.stage, b"new", check, activate)
        self.assertEqual(self.target.read_bytes(), b"new")
        self.assertFalse((self.stage / "rolled-back.json").exists())


if __name__ == "__main__":
    unittest.main()
