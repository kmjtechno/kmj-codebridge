"""Test the candidate dispatcher in memory: no service, network or root access."""
import contextlib
import importlib.util
import io
from pathlib import Path
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts" / "production"
HISTORICAL_DISPATCHER = Path(__file__).resolve().parent / "fixtures" / "elite-fast-release-v2-ba82d12ce715.py.txt"
spec = importlib.util.spec_from_file_location("candidate", ROOT / "elite_universal_v3_request_candidate.py")
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
SHA = "a" * 40


class RequestTest(unittest.TestCase):
    def setUp(self):
        self.raw = HISTORICAL_DISPATCHER.read_bytes()
        self.mod = types.ModuleType("candidate_dispatcher")
        self.mod.__file__ = str(ROOT / "elite_fast_release_v2.py")
        exec(compile(candidate.build_candidate(self.raw), self.mod.__file__, "exec"), self.mod.__dict__)

    def test_exact_predecessor_required(self):
        with self.assertRaisesRegex(ValueError, "PREDECESSOR_MISMATCH"):
            candidate.build_candidate(self.raw + b"\n")
        with self.assertRaisesRegex(ValueError, "PREDECESSOR_MISMATCH"):
            candidate.build_candidate((ROOT / "elite_fast_release_v2.py").read_bytes())

    def test_fixed_request_is_not_live_receipt(self):
        m = self.mod
        unit = "kmj-codebridge-artifact-release-v3.service"
        responses = [
            types.SimpleNamespace(returncode=0, stdout=unit + "\n"),
            types.SimpleNamespace(returncode=0, stdout="LoadState=loaded\nNeedDaemonReload=no\n"),
        ]
        with patch.object(m, "github_json", return_value={"object": {"sha": SHA}}), \
             patch.object(m, "report_v3_record", return_value=({"phase": "idle"}, "ACTIVE")), \
             patch.object(m.subprocess, "run", side_effect=responses), \
             patch.object(m, "invoke_fixed") as invoke, \
             contextlib.redirect_stdout(io.StringIO()) as out:
            m.run_codebridge_v3("release", None)
        self.assertEqual(invoke.call_args.args[0], ["/usr/bin/systemctl", "start", "--no-block", unit])
        self.assertIn("V3_REQUEST_ACCEPTED_NOT_LIVE_ATTESTED", out.getvalue())

    def test_pinned_request_or_uncertain_transaction_never_starts(self):
        m = self.mod
        for sha, record in [(SHA, {"phase": "idle"}), (None, {"phase": "blocked"}), (None, None)]:
            with patch.object(m, "github_json", return_value={"object": {"sha": SHA}}), \
                 patch.object(m, "report_v3_record", return_value=(record, "ACTIVE")), \
                 patch.object(m, "invoke_fixed") as invoke, \
                 self.assertRaises(m.Blocked):
                m.run_codebridge_v3("release", sha)
            invoke.assert_not_called()

    def test_wrong_timer_target_never_starts(self):
        m = self.mod
        with patch.object(m, "github_json", return_value={"object": {"sha": SHA}}), \
             patch.object(m, "report_v3_record", return_value=({"phase": "idle"}, "ACTIVE")), \
             patch.object(m.subprocess, "run", return_value=types.SimpleNamespace(returncode=0, stdout="other.service\n")), \
             patch.object(m, "invoke_fixed") as invoke, \
             self.assertRaisesRegex(m.Blocked, "V3_TIMER_TARGET_UNVERIFIED"):
            m.run_codebridge_v3("release", None)
        invoke.assert_not_called()


if __name__ == "__main__":
    unittest.main()
