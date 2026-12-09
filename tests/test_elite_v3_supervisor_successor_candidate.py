"""Offline tests; never import or execute the candidate as a controller."""
import ast
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "candidate", ROOT / "elite_v3_supervisor_successor_candidate.py")
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
OLD = (ROOT / "owner_elite_artifact_release_v3.py").read_bytes()
OBSERVER = (ROOT / "elite_supervisor_binding_v3.py").read_bytes()


class CandidateTests(unittest.TestCase):
    def test_exact_deterministic_candidate_and_valid_python(self):
        first = candidate.build_candidate(OLD, OBSERVER)
        self.assertEqual(first, candidate.build_candidate(OLD, OBSERVER))
        self.assertEqual(candidate.digest(first), candidate.SUCCESSOR_SHA256)
        self.assertNotEqual(first, OLD)
        ast.parse(first)
        self.assertIn(b'V3_FLEET_LIVE=NOT_ATTESTED', first)
        self.assertIn(b'report_supervisor_bindings(adapter, observed_state["release"])', first)
        self.assertEqual(candidate.digest(OLD), candidate.PREDECESSOR_SHA256)

    def test_modified_inputs_rejected(self):
        for old, observer in ((OLD + b"\n", OBSERVER), (OLD, OBSERVER + b"\n")):
            with self.assertRaisesRegex(ValueError, "MISMATCH"):
                candidate.build_candidate(old, observer)

    def test_invalid_successor_digest_rejected(self):
        with patch.object(candidate, "SUCCESSOR_SHA256", "0" * 64):
            with self.assertRaisesRegex(ValueError, "SUCCESSOR_MISMATCH"):
                candidate.build_candidate(OLD, OBSERVER)

    def test_no_stale_gateway_observation_before_fence_completion(self):
        raw = candidate.build_candidate(OLD, OBSERVER).decode()
        recovery = raw.split("    def recover_live(self, identity, fence):", 1)[1]
        self.assertLess(recovery.index("self.last_verified_gateway = None"),
                        recovery.index("validate_cutover_fence(fence)"))
        self.assertLess(recovery.index("sync_directory(self.r.LOCK.parent)"),
                        recovery.index("self.last_verified_gateway = observed"))


if __name__ == "__main__":
    unittest.main()
