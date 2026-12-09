"""Unit-scoped replacement regression tests, no real systemd/agent operations."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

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



class SocketLifecycleTests(unittest.TestCase):
    def test_kernel_uids_all_match(self):
        m.status_uid("Name:\tnode\nUid:\t991\t991\t991\t991\n", 991)
        for invalid in ("Uid: 991 0 991 991", "Uid: 0 0 0 0",
                        "Uid: 991 991 991 991\nUid: 991 991 991 991", ""):
            with self.assertRaisesRegex(m.Blocked, "UID_MISMATCH"):
                m.status_uid(invalid, 991)

    def test_live_proc_start_identity(self):
        self.assertRegex(m.process_identity(os.getpid(), os.getuid()),
                         r"^[a-f0-9-]{36}:[0-9]+$")

    def test_socket_wakes_before_process_observation(self):
        installer = Mock()
        order = []
        installer.private_socket_probe.side_effect = lambda: order.append("rpc")
        def observed(*_):
            order.append("identity")
            return (123, "boot:start")
        with patch.object(m, "unit", return_value={}), patch.object(
                m, "expected_process", side_effect=observed):
            self.assertEqual(m.probe_live(installer, "/verified/runtime"), (123, "boot:start"))
        self.assertEqual(order, ["rpc", "identity", "rpc", "identity"])

    def test_probe_rejects_identity_drift_and_same_predecessor(self):
        installer = Mock()
        with patch.object(m, "unit", return_value={}), patch.object(
                m, "expected_process", side_effect=[(123, "boot:1"), (124, "boot:2")]):
            with self.assertRaisesRegex(m.Blocked, "RPC_PROCESS_CHANGED"):
                m.probe_live(installer, "/verified/runtime")
        with patch.object(m, "unit", return_value={}), patch.object(
                m, "expected_process", return_value=(123, "boot:1")):
            with self.assertRaisesRegex(m.Blocked, "FRESH_PROCESS_REQUIRED"):
                m.probe_live(installer, "/verified/runtime", exclude=(123, "boot:1"))

    def test_no_retry_on_identity_or_rpc_failure(self):
        installer = Mock()
        with patch.object(m, "unit", return_value={}), patch.object(
                m, "expected_process", side_effect=m.Blocked("DEV_SWAP_PROCESS_UID_MISMATCH")):
            with self.assertRaisesRegex(m.Blocked, "UID_MISMATCH"):
                m.probe_live(installer, "/verified/runtime")
        installer.private_socket_probe.assert_called_once()



@unittest.skipUnless(os.geteuid() == 0, "root custody fixture")
class RestoredRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.target = self.root / "service"
        self.target.write_bytes(b"old")
        self.target.chmod(0o644)
        self.stage = self.root / ".kmj-dev-supervisor-transaction-8rgbi880"
        self.stage.mkdir(mode=0o700)
        self.before = h.snapshot(self.target)
        self.plan = {"state": "REPLACEMENT_CANDIDATE",
                     "originalSha256": hashlib.sha256(b"old").hexdigest(),
                     "candidateSha256": hashlib.sha256(b"new").hexdigest()}
        backup = h.exclusive(self.stage / "original.service", b"old", 0o600)
        dev = self.before["identity"][0]
        unused = max(backup["identity"][1], self.before["identity"][1]) + 10
        self.record = {"original": [dev, unused, 0],
                       "candidate": [dev, unused + 1, 0],
                       "sha256": self.plan["candidateSha256"]}
        h.exclusive(self.stage / "prepared.json", json.dumps(self.record).encode(), 0o600)
        for key, value in (("UNIT_DIR", self.root), ("TARGET", self.target)):
            patcher = patch.object(m, key, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_restored_record_preserves_all_evidence_and_target(self):
        self.assertEqual(m.reconcile_restored(h, self.stage, self.before, self.plan,
                                              lambda: None, lambda: None),
                         "RESTORED_PREDECESSOR_RECONCILED")
        receipt = json.loads((self.stage / "rolled-back.json").read_text())
        self.assertEqual(receipt["state"], "RECONCILED_PREDECESSOR")
        self.assertFalse(receipt["historicalRollbackProven"])
        self.assertEqual(h.snapshot(self.target), self.before)
        m.require_no_uncertain_transaction()

    def test_unknown_candidate_and_extra_files_fail_closed(self):
        with self.assertRaisesRegex(m.Blocked, "PREIMAGE_UNVERIFIED"):
            m.restored_snapshot(h, self.stage, self.before,
                                {**self.plan, "candidateSha256": "f" * 64})
        (self.stage / "candidate.service").write_bytes(b"new")
        with self.assertRaisesRegex(m.Blocked, "STAGE_CONTENTS"):
            m.restored_snapshot(h, self.stage, self.before, self.plan)
        self.assertFalse((self.stage / "rolled-back.json").exists())

    def test_failed_live_probe_never_creates_terminal(self):
        def denied():
            raise m.Blocked("RPC_UNVERIFIED")
        with self.assertRaisesRegex(m.Blocked, "RPC_UNVERIFIED"):
            m.reconcile_restored(h, self.stage, self.before, self.plan,
                                 lambda: None, denied)
        self.assertFalse((self.stage / "rolled-back.json").exists())


if __name__ == "__main__":
    unittest.main()
