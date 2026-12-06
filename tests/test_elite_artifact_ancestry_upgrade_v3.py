"""Exact installed/candidate change-set regressions; no host operations."""
import contextlib
import importlib.util
import json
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

    def test_unconfirmed_apply_and_arbitrary_arguments_are_rejected(self):
        for args in (["--apply"], ["--apply", "--confirm"], ["--path", "/tmp"],
                     [p.CONFIRM], ["--apply", p.CONFIRM, "--force"]):
            with self.subTest(args=args), self.assertRaisesRegex(
                    p.Blocked, "EXPLICIT_OWNER_CONFIRMATION_REQUIRED"):
                p.main(args)

    def test_exact_local_owner_arguments_dispatch_only_to_fixed_candidate(self):
        with patch.object(p.os, "geteuid", return_value=0), \
                patch.object(p.sys, "platform", "linux"), \
                patch.object(p.socket, "gethostname", return_value="KMJ-elite"), \
                patch.object(p, "qualify", return_value={"state": "EXACT_PREDECESSOR"}) as dry, \
                patch.object(p, "reviewed_owner_candidate",
                             return_value={"state": "REPLACEMENTS_VERIFIED"}) as apply, \
                patch("builtins.print"):
            self.assertEqual(p.main([]), 0)
            dry.assert_called_once_with()
            apply.assert_not_called()
            self.assertEqual(p.main(["--apply", p.CONFIRM]), 0)
            apply.assert_called_once_with()
            apply.return_value = {"state": "ROLLED_BACK"}
            self.assertEqual(p.main(["--apply", p.CONFIRM]), 2)
            apply.reset_mock()
            with patch.object(p.socket, "gethostname", return_value="other-host"):
                with self.assertRaisesRegex(p.Blocked, "OWNER_HOST_REQUIRED"):
                    p.main(["--apply", p.CONFIRM])
            apply.assert_not_called()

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
        journal = json.loads((result["backup"] / "prepared.json").read_bytes())
        self.assertEqual(journal["files"], list(self.names))
        for name in self.names:
            self.assertEqual(journal["originals"][name]["identity"],
                             list(self.original[name]["identity"]))
            self.assertEqual(journal["originals"][name]["sha256"],
                             p.digest(self.original[name]["data"]))
            self.assertEqual(journal["replacements"][name]["identity"],
                             list(result["expected"][name]["identity"]))
            self.assertEqual(journal["replacements"][name]["sha256"],
                             p.digest(self.new[name]))
            index = self.names.index(name)
            backup = result["backup"] / (str(index) + ".original")
            self.assertEqual(journal["backups"][name]["identity"],
                             list(self.helper.snapshot(backup, private=True)["identity"]))
            self.assertEqual(journal["backups"][name]["sha256"],
                             p.digest(self.original[name]["data"]))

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
                for index, restored in enumerate(self.names[:self.names.index(name) + 1]):
                    journal = json.loads((result["backup"] /
                                          (str(index) + ".rollback-prepared.json")).read_bytes())
                    actual = self.helper.snapshot(self.install / restored)
                    self.assertEqual(journal["restorationIdentity"], list(actual["identity"]))
                    self.assertEqual(journal["sha256"], p.digest(actual["data"]))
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



@unittest.skipUnless(sys.platform == "linux", "Linux exclusive signer marker")
class SignerExclusionTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("fence_helper", ROOT / p.HELPER)
        self.helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.helper)
        self.tmp = tempfile.TemporaryDirectory(prefix="v3-fence-fixture-")
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.lock = self.directory / "single-flight.lock"
        self.recovery = self.directory / "single-flight-recovery.lock"
        for name, value in (("SIGNER_DIR", self.directory),
                            ("SIGNER_LOCK", self.lock), ("SIGNER_RECOVERY", self.recovery)):
            change = patch.object(p, name, value)
            change.start()
            self.addCleanup(change.stop)
        self.fence = p.OwnerSignerExclusion(self.helper)
        identity = patch.object(self.fence, "directory_identity", return_value=((1, 2, 3, 4),))
        self.identity = identity.start()
        self.addCleanup(identity.stop)

    def test_verified_owned_marker_and_exclusive_creation(self):
        self.fence.acquire()
        self.assertEqual(self.lock.read_bytes(), p.FENCE_MARKER)
        self.assertEqual(self.lock.stat().st_mode & 0o777, 0o600)
        self.fence.verify()
        other = p.OwnerSignerExclusion(self.helper)
        with patch.object(other, "directory_identity", return_value=((1, 2, 3, 4),)):
            with self.assertRaisesRegex(p.Blocked, "SIGNER_FENCE_PRESENT"):
                other.acquire()
        self.fence.release()
        self.assertFalse(self.lock.exists())

    def test_existing_recovery_marker_remains_untouched(self):
        self.recovery.write_bytes(b"existing recovery")
        with self.assertRaisesRegex(p.Blocked, "SIGNER_FENCE_PRESENT"):
            self.fence.acquire()
        self.assertEqual(self.recovery.read_bytes(), b"existing recovery")
        self.assertFalse(self.lock.exists())

    def test_replaced_marker_or_directory_change_never_released(self):
        self.fence.acquire()
        original = self.directory / "original-marker"
        self.lock.rename(original)
        self.lock.write_bytes(p.FENCE_MARKER)
        self.lock.chmod(0o600)
        with self.assertRaisesRegex(p.Blocked, "SIGNER_FENCE_CHANGED"):
            self.fence.release()
        self.assertTrue(self.lock.exists())
        self.assertTrue(original.exists())


class OrchestrationTests(unittest.TestCase):
    def setUp(self):
        import types
        self.calls = []
        self.old = {
            "scripts/production/elite-artifact-evidence-v3.mjs": {
                "data": (ROOT / "tests/fixtures/v3-historical-evidence.mjs.txt").read_bytes()},
            "scripts/production/elite-artifact-local-ancestry-v3.mjs": {
                "data": (ROOT / "tests/fixtures/v3-historical-local-ancestry.mjs.txt").read_bytes()},
            p.MANIFEST: {"data": p.encode(p.OLD_PINS)},
        }
        self.new = {name: (ROOT / name).read_bytes() for name in p.CHANGES}
        self.new[p.MANIFEST] = p.encode(p.NEW_PINS)
        self.baseline = {"guards": {p.INSTALL / name: value for name, value in self.old.items()},
                         "target": {}, "timerActive": True}
        self.plan = {"state": "EXACT_PREDECESSOR", "replacements": self.new}
        self.active = True
        self.fenced = False
        self.locked = False

        @contextlib.contextmanager
        def lock(_):
            self.calls.append("root-lock")
            self.locked = True
            try:
                yield lambda: self.assertTrue(self.locked)
            finally:
                self.locked = False
                self.calls.append("root-unlock")

        def initial(baseline, target, paused):
            self.assertIs(baseline, self.baseline)
            self.assertFalse(paused)
            self.assertTrue(self.locked)
            self.calls.append("initial")

        def acquire():
            self.assertTrue(self.locked)
            self.assertFalse(self.fenced)
            self.fenced = True
            self.calls.append("signer-fence")

        def stop():
            self.assertTrue(self.fenced)
            self.active = False
            self.calls.append("timer-stop")

        def restore(baseline):
            self.assertTrue(self.locked and self.fenced)
            self.active = baseline["timerActive"]
            self.calls.append("timer-restore")

        def release():
            self.assertTrue(self.active and self.locked and self.fenced)
            self.fenced = False
            self.calls.append("signer-release")

        self.helper = types.SimpleNamespace(existing_lock=lock)
        self.host = types.SimpleNamespace(lock="fixture", verify=initial,
                                          stop_timer=stop, restore_timer=restore)
        self.exclusion = types.SimpleNamespace(
            acquire=acquire, release=release,
            verify=lambda: self.assertTrue(self.fenced))

    def verify(self, helper, host, baseline, expected, paused):
        self.assertTrue(self.locked and self.fenced)
        self.assertEqual(self.active, not paused)
        self.assertEqual(set(expected), set(self.old))

    def run_transaction(self, transaction):
        return p.run_fenced_migration(self.helper, self.host, self.baseline,
                                      self.plan, self.exclusion, self.verify,
                                      transaction)

    def test_verified_install_and_verified_rollback_restore_only_original_timer(self):
        for state in ("REPLACEMENTS_VERIFIED", "ROLLED_BACK"):
            with self.subTest(state=state):
                self.calls.clear()
                def transaction(helper, install, original, replacements, check):
                    self.assertFalse(self.active)
                    check(original)
                    values = ({name: {"data": raw} for name, raw in self.new.items()}
                              if state == "REPLACEMENTS_VERIFIED" else self.old)
                    check(values)
                    return {"state": state, "expected": values}
                self.assertEqual(self.run_transaction(transaction)["state"], state)
                self.assertEqual(self.calls, ["root-lock", "initial", "signer-fence",
                                              "timer-stop", "timer-restore",
                                              "signer-release", "root-unlock"])
                self.assertFalse(self.fenced)

    def test_uncertain_transaction_or_invalid_result_retains_signer_fence(self):
        def uncertain(*_):
            raise OSError("uncertain replacement")
        with self.assertRaises(OSError):
            self.run_transaction(uncertain)
        self.assertTrue(self.fenced)
        self.assertFalse(self.active)
        self.assertNotIn("signer-release", self.calls)
        self.assertNotIn("timer-restore", self.calls)

    def test_inconsistent_success_receipt_never_restarts_timer(self):
        def invalid(*_):
            return {"state": "REPLACEMENTS_VERIFIED", "expected": self.old}
        with self.assertRaisesRegex(p.Blocked, "RESULT_MAP_UNVERIFIED"):
            self.run_transaction(invalid)
        self.assertTrue(self.fenced)
        self.assertFalse(self.active)
        self.assertNotIn("signer-release", self.calls)



if __name__ == "__main__":
    unittest.main()
