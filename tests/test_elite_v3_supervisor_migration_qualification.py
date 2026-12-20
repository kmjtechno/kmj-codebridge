"""Exact byte qualification regression tests; no privileged host operations."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(
        name, ROOT / "scripts/production" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


p = load("elite_v3_supervisor_migration_qualification")
builder = load("elite_v3_supervisor_successor_candidate")


class QualificationTests(unittest.TestCase):
    def setUp(self):
        self.controller = (ROOT / p.CONTROLLER).read_bytes()
        observer = (ROOT / "scripts/production/elite_supervisor_binding_v3.py").read_bytes()
        self.candidate = builder.build_candidate(self.controller, observer)
        self.installed = {name: (ROOT / name).read_bytes() for name in p.NEW_PINS}
        self.manifest = p.encode(p.NEW_PINS)

    def plan(self):
        return p.qualify(self.controller, self.installed, self.manifest, self.candidate)

    def test_exact_current_enrollment_only_plans_controller(self):
        result = self.plan()
        self.assertEqual(result["state"], "EXACT_PREDECESSOR")
        self.assertEqual(result["plannedFiles"], [p.CONTROLLER])
        self.assertEqual(result["manifestSha256"], p.NEW_MANIFEST_SHA256)
        self.assertEqual(result["authorization"], "NONE")
        self.assertFalse(result["changesApplied"])
        self.assertFalse(result["hostVerified"])

    def test_exact_historical_enrollment_also_qualified(self):
        self.installed["scripts/production/elite-artifact-evidence-v3.mjs"] = (
            ROOT / "tests/fixtures/v3-historical-evidence.mjs.txt").read_bytes()
        self.installed["scripts/production/elite-artifact-local-ancestry-v3.mjs"] = (
            ROOT / "tests/fixtures/v3-historical-local-ancestry.mjs.txt").read_bytes()
        self.manifest = p.encode(p.OLD_PINS)
        self.assertEqual(self.plan()["manifestSha256"], p.OLD_MANIFEST_SHA256)

    def test_already_current_is_read_only_noop(self):
        self.controller = self.candidate
        self.assertEqual(self.plan()["state"], "ALREADY_CURRENT")
        self.assertEqual(self.plan()["plannedFiles"], [])

    def test_every_dependency_tamper_refused(self):
        for name in self.installed:
            raw = self.installed[name]
            self.installed[name] = raw + b" "
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "DEPENDENCY_CHANGED"):
                self.plan()
            self.installed[name] = raw

    def test_unknown_manifest_controller_candidate_or_extra_file_refused(self):
        old = self.manifest
        self.manifest += b" "
        with self.assertRaisesRegex(ValueError, "MANIFEST_UNKNOWN"):
            self.plan()
        self.manifest = old
        self.installed["unknown"] = b"unknown"
        with self.assertRaisesRegex(ValueError, "DEPENDENCY_SET_INVALID"):
            self.plan()
        del self.installed["unknown"]
        original = self.controller
        self.controller += b" "
        with self.assertRaisesRegex(ValueError, "CONTROLLER_UNKNOWN"):
            self.plan()
        self.controller = original
        self.candidate += b" "
        with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
            self.plan()


if __name__ == "__main__":
    unittest.main()
