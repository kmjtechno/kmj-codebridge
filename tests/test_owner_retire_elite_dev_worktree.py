"""Offline maintenance guard tests. No installed unit or real config is used."""
import importlib.util
import os
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "adapter", ROOT / "owner_retire_elite_dev_worktree.py")
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


core_spec = importlib.util.spec_from_file_location(
    "retirement", ROOT / "elite_lossless_worktree_retirement.py")
retirement = importlib.util.module_from_spec(core_spec)
core_spec.loader.exec_module(retirement)


class Core:
    LANE = retirement.LANE
    SHA = retirement.SHA

    def __init__(self, uncertain=False):
        self.uncertain = uncertain
        self.called = False

    def sync(self, folder):
        pass

    def retire(self, root, active, archive, lane, head, check):
        self.called = True
        check()
        if self.uncertain:
            raise ValueError("uncertain move")
        return {"state": "RETAINED_LOCKED_WORKTREE",
                "activeSlotReleased": True, "dataDeleted": False}


@unittest.skipUnless(os.name == "posix", "POSIX guard")
class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name).resolve()
        self.archive = self.state / "archive"
        self.guard = self.state / "agent.lock.mutation"
        self.lock = self.state / "agent.lock"

    def run_core(self, core, check=lambda: None):
        return a.run_offline(core, self.state, self.state / "root",
                             self.state / "active", self.archive, "lane", "a" * 40, check)

    def test_existing_agent_or_guard_refuses_mutation(self):
        core = Core()
        self.lock.write_text("existing lock")
        with self.assertRaisesRegex(ValueError, "AGENT_LOCK_PRESENT"):
            self.run_core(core)
        self.lock.unlink()
        self.guard.mkdir(mode=0o700)
        with self.assertRaises(FileExistsError):
            self.run_core(core)
        self.assertFalse(core.called)
        self.assertTrue(self.guard.is_dir())

    def test_success_releases_only_own_guard(self):
        core = Core()
        result = self.run_core(core)
        self.assertTrue(result["activeSlotReleased"])
        self.assertTrue(self.archive.is_dir())
        self.assertFalse(self.guard.exists())
        journal = self.state / "dev-retirement-journal"
        stem = "lane-" + "a" * 40
        for suffix, phase in ((".intent.json", "MOVE_INTENT"),
                              (".complete.json", "RETAINED_LOCKED_WORKTREE")):
            file = journal / (stem + suffix)
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(file.read_bytes())["phase"], phase)

    def test_uncertainty_retains_guard(self):
        with self.assertRaisesRegex(ValueError, "uncertain move"):
            self.run_core(Core(uncertain=True))
        self.assertTrue(self.guard.is_dir())
        journal = self.state / "dev-retirement-journal"
        stem = "lane-" + "a" * 40
        self.assertTrue((journal / (stem + ".intent.json")).is_file())
        self.assertFalse((journal / (stem + ".complete.json")).exists())

    def test_prior_intent_requires_owner_reconciliation(self):
        journal = self.state / "dev-retirement-journal"
        journal.mkdir(mode=0o700)
        file = journal / ("lane-" + "a" * 40 + ".intent.json")
        file.write_bytes(b"existing owner evidence")
        core = Core()
        with self.assertRaisesRegex(ValueError, "JOURNAL_EXISTS"):
            self.run_core(core)
        self.assertFalse(core.called)
        self.assertTrue(self.guard.is_dir())
        self.assertEqual(file.read_bytes(), b"existing owner evidence")

    def test_running_or_ambiguous_service_denied(self):
        good = dict(zip(a.KEYS, (a.UNIT, "loaded", "inactive", "dead", "0", "0",
                                "kmjdev", "kmjdev", "/etc/systemd/system/" + a.UNIT, "no")))
        a.verify_stopped(good)
        for field, value in (("ActiveState", "active"), ("MainPID", "123"),
                             ("Job", "42"), ("NeedDaemonReload", "yes")):
            with self.assertRaisesRegex(ValueError, "AGENT_NOT_STOPPED"):
                a.verify_stopped({**good, field: value})


if __name__ == "__main__":
    unittest.main()
