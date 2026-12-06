"""Exact installed/candidate change-set regressions; no host operations."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "v3_ancestry_plan",
    ROOT / "scripts/production/owner_upgrade_elite_artifact_ancestry_v3.py")
p = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(p)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.controller = (ROOT / p.CONTROLLER).read_bytes()
        self.candidate = {name: (ROOT / name).read_bytes() for name in p.CHANGES}
        self.installed = {name: (ROOT / name).read_bytes() for name in p.OLD_PINS}
        self.installed["scripts/production/elite-artifact-evidence-v3.mjs"] = (
            ROOT / "tests/fixtures/v3-historical-evidence.mjs.txt").read_bytes()
        self.installed["scripts/production/elite-artifact-local-ancestry-v3.mjs"] = (
            ROOT / "tests/fixtures/v3-historical-local-ancestry.mjs.txt").read_bytes()
        self.manifest = p.encode(p.OLD_PINS)

    def plan(self):
        return p.plan_change_set(self.controller, self.installed,
                                 self.candidate, self.manifest)

    def test_exact_reviewed_predecessor_and_candidate(self):
        self.assertEqual(p.digest((ROOT / p.HELPER).read_bytes()), p.HELPER_SHA256)
        result = self.plan()
        self.assertEqual(result["state"], "EXACT_PREDECESSOR")
        self.assertEqual(result["manifestSha256"], p.OLD_MANIFEST_SHA256)
        self.assertEqual(result["candidateManifestSha256"], p.NEW_MANIFEST_SHA256)
        self.assertEqual(list(result["replacements"]), [*p.CHANGES, p.MANIFEST])
        self.assertEqual(result["replacements"][p.MANIFEST], p.encode(p.NEW_PINS))
        self.assertEqual(set(p.OLD_PINS) - set(p.CHANGES),
                         {name for name in p.NEW_PINS if p.OLD_PINS[name] == p.NEW_PINS[name]})

    def test_already_current_is_noop(self):
        self.installed.update(self.candidate)
        self.manifest = p.encode(p.NEW_PINS)
        self.assertEqual(self.plan()["replacements"], {})
        self.assertEqual(self.plan()["state"], "ALREADY_CURRENT")

    def test_mixed_install_and_unknown_source_fail_closed(self):
        for name in p.CHANGES:
            old = self.installed[name]
            self.installed[name] = self.candidate[name]
            with self.subTest(name=name), self.assertRaisesRegex(p.Blocked, "DEPENDENCY_CHANGED"):
                self.plan()
            self.installed[name] = old
        self.manifest = p.encode(p.NEW_PINS)
        with self.assertRaisesRegex(p.Blocked, "DEPENDENCY_CHANGED"):
            self.plan()

    def test_tampered_candidate_manifest_controller_and_unrelated_dependency_rejected(self):
        original = self.manifest
        self.manifest += b" "
        with self.assertRaisesRegex(p.Blocked, "MANIFEST_UNKNOWN"):
            self.plan()
        self.manifest = original
        self.controller += b" "
        with self.assertRaisesRegex(p.Blocked, "CONTROLLER_UNEXPECTED"):
            self.plan()
        self.controller = (ROOT / p.CONTROLLER).read_bytes()
        name = next(iter(p.CHANGES))
        self.candidate[name] += b" "
        with self.assertRaisesRegex(p.Blocked, "CANDIDATE_DEPENDENCY_CHANGED"):
            self.plan()
        self.candidate[name] = (ROOT / name).read_bytes()
        self.installed["src/http.js"] += b" "
        with self.assertRaisesRegex(p.Blocked, "INSTALLED_DEPENDENCY_CHANGED"):
            self.plan()

    def test_apply_and_arbitrary_arguments_are_not_available(self):
        for args in (["--apply"], ["--apply", "--confirm"], ["--path", "/tmp"]):
            with self.subTest(args=args), self.assertRaisesRegex(p.Blocked, "PLAN_ONLY"):
                p.main(args)


if __name__ == "__main__":
    unittest.main()
