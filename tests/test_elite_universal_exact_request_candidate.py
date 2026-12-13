"""Offline source qualification. No service, network, signing or host writes."""
import ast
import importlib.util
from pathlib import Path
import tempfile
import subprocess
import unittest
import shutil

ROOT = Path(__file__).resolve().parents[1] / "scripts" / "production"
spec = importlib.util.spec_from_file_location("candidate", ROOT / "elite_universal_exact_request_candidate.py")
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)


class ExactRequestTests(unittest.TestCase):
    def setUp(self):
        self.signer = (ROOT / "elite-auto-sign-artifact-v3.mjs").read_bytes()
        self.controller = candidate.build_installed_observer_fixture(
            (ROOT / "owner_elite_artifact_release_v3.py").read_bytes())

    def test_frozen_inputs_and_successor_pins(self):
        s, c = candidate.build_exact_request_successor(self.signer, self.controller)
        self.assertEqual(candidate.digest(s), candidate.SIGNER_NEW)
        self.assertEqual(candidate.digest(c), candidate.CONTROLLER_NEW)
        self.assertEqual(candidate.digest(self.signer), candidate.SIGNER_OLD)
        self.assertEqual(candidate.digest(self.controller), candidate.CONTROLLER_OLD)
        self.assertIn(b"V3_REQUEST_SOURCE_MOVED", s)
        self.assertIn(b"V3_REQUEST_OTHER_SIGNER_TRANSACTION_ACTIVE", s)
        self.assertIn(b"V3_REQUEST_BUNDLE_MISMATCH", c)
        self.assertIn(b"V3_REQUEST_OTHER_TRANSACTION_ACTIVE", c)
        self.assertIn(b"verified_sources()", c)
        self.assertIn(b"adapter.is_live", c)
        ast.parse(c)
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "candidate.mjs"
            file.write_bytes(s)
            node = shutil.which("node")
            self.assertIsNotNone(node)
            result = subprocess.run([node, "--check", str(file)], capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr.decode())

    def test_migration_refuses_unknown_manifest_or_dependency_map(self):
        with self.assertRaisesRegex(ValueError, "MANIFEST_UNKNOWN"):
            candidate.plan_exact_request_migration(self.controller, {}, b"{}")
        manifest = candidate.encode_manifest(candidate.OLD_PINS)
        with self.assertRaisesRegex(ValueError, "DEPENDENCY_SET_INVALID"):
            candidate.plan_exact_request_migration(self.controller, {}, manifest)
        dependencies = {name: b"wrong" for name in candidate.OLD_PINS}
        with self.assertRaisesRegex(ValueError, "DEPENDENCY_CHANGED"):
            candidate.plan_exact_request_migration(self.controller, dependencies, manifest)
        for pins in (candidate.OLD_PINS, candidate.ANCESTRY_PINS):
            old = candidate.encode_manifest(pins)
            new = candidate.encode_manifest({**pins, candidate.SIGNER_PATH: candidate.SIGNER_NEW})
            self.assertEqual(candidate.digest(new), candidate.MANIFEST_SUCCESSORS[candidate.digest(old)])

    def test_denies_changed_source(self):
        for s, c in [(self.signer + b"\n", self.controller),
                     (self.signer, self.controller + b"\n")]:
            with self.assertRaisesRegex(ValueError, "PREDECESSOR_MISMATCH"):
                candidate.build_exact_request_successor(s, c)

    def test_request_check_precedes_signer_fence_and_controller_cycle(self):
        s, c = candidate.build_exact_request_successor(self.signer, self.controller)
        self.assertLess(s.index(b"V3_REQUEST_SOURCE_MOVED"), s.index(b"return adapter.withFence"))
        run = c[c.index(b"def run(argv):"):]
        self.assertLess(run.index(b"V3_REQUEST_OTHER_TRANSACTION_ACTIVE"), run.index(b"cycle(adapter"))
        self.assertIn(b"need(argv == [] or", run)


if __name__ == "__main__":
    unittest.main()
