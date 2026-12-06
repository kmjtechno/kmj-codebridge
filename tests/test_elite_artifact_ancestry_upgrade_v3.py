"""Exact installed/candidate change-set regressions; no host operations."""
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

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

@unittest.skipUnless(sys.platform == "linux", "Linux replacement transaction")
class ReplacementTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("historical_upgrade", ROOT / p.HELPER)
        self.helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.helper)
        self.tmp = tempfile.TemporaryDirectory(prefix="v3-ancestry-fixture-")
        self.addCleanup(self.tmp.cleanup)
        self.install = Path(self.tmp.name)
        self.names = (*p.CHANGES, p.MANIFEST)
        old = {
            "scripts/production/elite-artifact-evidence-v3.mjs": (
                ROOT / "tests/fixtures/v3-historical-evidence.mjs.txt").read_bytes(),
            "scripts/production/elite-artifact-local-ancestry-v3.mjs": (
                ROOT / "tests/fixtures/v3-historical-local-ancestry.mjs.txt").read_bytes(),
            p.MANIFEST: p.encode(p.OLD_PINS),
        }
        self.new = {name: (ROOT / name).read_bytes() for name in p.CHANGES}
        self.new[p.MANIFEST] = p.encode(p.NEW_PINS)
        self.original = {}
        for name in self.names:
            file = self.install / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(old[name])
            file.chmod(0o644)
            self.original[name] = self.helper.snapshot(file)

    def check(self, expected):
        for name, record in expected.items():
            self.assertEqual(self.helper.snapshot(self.install / name), record)

    def apply(self):
        return p.replace_dependencies(self.helper, self.install, self.original,
                                      self.new, self.check)

    def assert_original_bytes(self):
        for name in self.names:
            self.assertEqual((self.install / name).read_bytes(), self.original[name]["data"])

    def test_exact_replacements_and_manifest_last_with_durable_backups(self):
        real_replace = os.replace
        replaced = []
        def recording_replace(source, target):
            replaced.append(str(target.relative_to(self.install)))
            real_replace(source, target)
        with patch.object(p.os, "replace", recording_replace):
            result = self.apply()
        self.assertEqual(result["state"], "REPLACEMENTS_VERIFIED")
        self.assertEqual(replaced, list(self.names))
        for index, name in enumerate(self.names):
            self.assertEqual((self.install / name).read_bytes(), self.new[name])
            self.assertEqual((result["backup"] / (str(index) + ".original")).read_bytes(),
                             self.original[name]["data"])
        self.assertTrue((result["backup"] / "committed.json").is_file())

    def test_replace_fault_at_each_target_restores_exact_original_bytes(self):
        real_replace = os.replace
        for name in self.names:
            with self.subTest(name=name):
                fired = False
                def fail_once(source, target):
                    nonlocal fired
                    if target == self.install / name and not fired:
                        fired = True
                        # Simulate failure AFTER rename but BEFORE its readback.
                        real_replace(source, target)
                        raise OSError("injected post-rename fault")
                    real_replace(source, target)
                with patch.object(p.os, "replace", fail_once):
                    result = self.apply()
                self.assertEqual(result["state"], "ROLLED_BACK")
                self.assertTrue(fired)
                self.assert_original_bytes()
                self.assertTrue((result["backup"] / "rolled-back.json").is_file())
                self.original = {name: self.helper.snapshot(self.install / name)
                                 for name in self.names}

    def test_unknown_replacement_is_not_overwritten_by_rollback(self):
        real_replace = os.replace
        first = self.install / self.names[0]
        def independent_change(source, target):
            real_replace(source, target)
            if target == first:
                other = self.install / "independent-change"
                other.write_bytes(b"independent bytes")
                other.chmod(0o644)
                real_replace(other, target)
                raise OSError("injected independent mutation")
        with patch.object(p.os, "replace", independent_change):
            with self.assertRaisesRegex(p.Blocked, "RECOVERY_TARGET_CHANGED"):
                self.apply()
        self.assertEqual(first.read_bytes(), b"independent bytes")
        self.assertEqual((self.install / p.MANIFEST).read_bytes(),
                         self.original[p.MANIFEST]["data"])

    def test_unknown_candidate_or_unverified_guard_does_not_stage_or_replace(self):
        self.new[self.names[0]] += b" "
        before = set(self.install.iterdir())
        with self.assertRaisesRegex(p.Blocked, "TRANSACTION_BYTES_INVALID"):
            self.apply()
        self.assertEqual(set(self.install.iterdir()), before)
        self.assert_original_bytes()



if __name__ == "__main__":
    unittest.main()
