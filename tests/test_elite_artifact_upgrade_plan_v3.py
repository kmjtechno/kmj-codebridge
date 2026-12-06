"""Upgrade admission and exact-source contract, without production operations."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts/production" / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


u = load("upgrade_plan", "owner_upgrade_elite_artifact_release_v3.py")
a = load("upgrade_reference", "owner_elite_artifact_release_v3.py")


def encode(value):
    return (json.dumps(value, separators=(",", ":")) + "\n").encode()


@unittest.skipUnless(sys.platform == "linux", "Linux controller upgrade")
class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        self.policy = {"schema": 3, "mode": "reviewed-source-artifact-only",
                       "repository": "kmjtechno/kmj-codebridge", "enabled": True,
                       "approvedAt": 1000, "expiresAt": 10000,
                       "maxSequence": 100, "reviewers": ["nskmedia"]}
        self.raw = encode(self.policy)
        self.state = {"schemaVersion": 1, "phase": "feed_ready",
                      "release": {"sequence": 63, "revision": "a" * 40,
                                  "manifestSha256": "b" * 64, "archiveSha256": "c" * 64},
                      "lastCutoverAt": 0, "errorCode": None,
                      "policySha256": hashlib.sha256(self.raw).hexdigest(), "cutoverFence": None}

    def validate(self, policy=None, state=None):
        return u.validate_enrollment((a, a), encode(policy or self.policy),
                                     encode(state or self.state), 5000)

    def test_existing_pending_enrollment_is_admitted_without_rewriting(self):
        before = copy.deepcopy(self.state)
        self.assertEqual(self.validate(), before)
        self.assertEqual(self.state, before)

    def test_policy_byte_binding_rejects_even_semantically_equal_reformat(self):
        raw = (json.dumps(self.policy, indent=2) + "\n").encode()
        with self.assertRaisesRegex(u.Blocked, "POLICY_BINDING"):
            u.validate_enrollment((a, a), raw, encode(self.state), 5000)

    def test_uncertain_cutovers_are_not_reset_or_replayed_by_upgrade(self):
        fence = {"pid": 12, "identity": "a" * 36 + ":1", "device": 1, "inode": 2,
                 "lockSha256": "d" * 64}
        for phase in ("cutover_started", "blocked"):
            value = {**self.state, "phase": phase, "cutoverFence": fence,
                     "errorCode": "V3_CUTOVER_FAILED_OR_ROLLED_BACK" if phase == "blocked" else None}
            with self.subTest(phase=phase), self.assertRaisesRegex(u.Blocked, "UNCERTAIN_TRANSACTION"):
                self.validate(state=value)

    def test_expired_revoked_or_reduced_policy_fails_closed(self):
        for change in ({"enabled": False}, {"expiresAt": 5000}, {"approvedAt": 5001},
                       {"maxSequence": 62}, {"reviewers": []}):
            policy = {**self.policy, **change}
            state = {**self.state, "policySha256": hashlib.sha256(encode(policy)).hexdigest()}
            with self.subTest(change=change), self.assertRaises(u.Blocked):
                self.validate(policy, state)


class UnitAdmissionTests(unittest.TestCase):
    def setUp(self):
        common = {"LoadState": "loaded", "DropInPaths": "", "NeedDaemonReload": "no", "Job": ""}
        self.service = {**common, "Id": u.SERVICE, "ActiveState": "failed", "SubState": "failed",
                        "MainPID": "0", "UnitFileState": "static", "FragmentPath": str(u.UNITS / u.SERVICE)}
        self.timer = {**common, "Id": u.TIMER, "ActiveState": "active", "SubState": "waiting",
                      "UnitFileState": "enabled", "FragmentPath": str(u.UNITS / u.TIMER)}

    def test_known_timer_and_quiescent_service_are_admitted(self):
        self.assertTrue(u.validate_units(self.service, self.timer))

    def test_active_pending_or_overridden_units_are_rejected(self):
        for name, change in (("service", {"ActiveState": "activating", "MainPID": "123"}),
                             ("service", {"Job": "48 /org/freedesktop/systemd1/job/48"}),
                             ("service", {"FragmentPath": "/untrusted/service"}),
                             ("service", {"DropInPaths": "/untrusted/override.conf"}),
                             ("timer", {"NeedDaemonReload": "yes"}),
                             ("timer", {"UnitFileState": "masked"})):
            service, timer = dict(self.service), dict(self.timer)
            (service if name == "service" else timer).update(change)
            with self.subTest(name=name, change=change), self.assertRaises(u.Blocked):
                u.validate_units(service, timer)


def authentic_predecessor():
    raw = (ROOT / "scripts/production/owner_elite_artifact_release_v3.py").read_bytes()
    for before, after in reversed(u.PATCHES):
        assert raw.count(after) == 1
        raw = raw.replace(after, before)
    # Independent historical identity prevents a reverse transform from inventing a predecessor.
    assert hashlib.sha256(raw).hexdigest() == "1298310464df572ed71e05dc69193757a2a9efe8e4a0f364fd0a74f4193559dc"
    return raw


class SourceContractTests(unittest.TestCase):
    def test_successor_is_the_exact_reviewed_controller_used_by_fresh_enrollment(self):
        raw = authentic_predecessor()
        actual = u.successor(raw)
        expected = (ROOT / "scripts/production/owner_elite_artifact_release_v3.py").read_bytes()
        self.assertEqual(actual, expected)
        self.assertEqual(hashlib.sha256(actual).hexdigest(),
                         "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828")

    def test_unknown_predecessor_or_altered_patch_never_produces_installable_bytes(self):
        raw = authentic_predecessor()
        with self.assertRaisesRegex(u.Blocked, "PREDECESSOR_MISMATCH"):
            u.successor(raw + b"# independent modification\n")
        bad = (*u.PATCHES[:-1], (u.PATCHES[-1][0], u.PATCHES[-1][1] + b"# bad replacement\n"))
        with patch.object(u, "PATCHES", bad), self.assertRaisesRegex(u.Blocked, "SUCCESSOR_MISMATCH"):
            u.successor(raw)


@unittest.skipUnless(sys.platform == "linux", "Linux root adapter fixture")
class HostPlanFilesystemTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="v3-plan-test-", dir=ROOT)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.install = self.root / "install"
        self.units = self.root / "units"
        self.units.mkdir()
        self.state_dir = self.root / "state"
        self.state_dir.mkdir()
        self.run = self.root / "run"
        self.run.mkdir()
        (self.run / "lock").mkdir()
        (self.run / "lock").chmod(0o1777)
        self.target = self.install / "scripts/production/owner_elite_artifact_release_v3.py"
        installer = load("v3_upgrade_fixture_installer", "owner_install_elite_artifact_release_v3.py")
        # This is the historical controller-only migration, not the current
        # enrollment. The V3 ancestry dependencies changed in a later PR.
        # Preserve the exact previously reviewed dependency map and bytes.
        historical = {
            "scripts/production/elite-artifact-evidence-v3.mjs": (
                "v3-historical-evidence.mjs.txt",
                "a1184b3787766d8da262ec977cc12f81184a82eb46e0b24265a2a7b66be15905"),
            "scripts/production/elite-artifact-local-ancestry-v3.mjs": (
                "v3-historical-local-ancestry.mjs.txt",
                "7fd0c550790e3aebd48e7bb2adeb71995db7c1ecc16ec12c4ad54e0267ba4a67"),
        }
        pins = {name: installer.FILES[name] for name in a.SOURCE_FILES}
        for name in a.SOURCE_FILES:
            file = self.install / name
            file.parent.mkdir(parents=True, exist_ok=True)
            if name in historical:
                fixture, expected = historical[name]
                raw = (ROOT / "tests/fixtures" / fixture).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), expected)
                pins[name] = expected
            else:
                raw = (ROOT / name).read_bytes()
            file.write_bytes(raw)
            file.chmod(0o644)
        self.target.write_bytes(authentic_predecessor())
        self.target.chmod(0o644)
        self.manifest = self.install / "installed-sources.json"
        self.manifest.write_bytes(encode(pins))
        self.manifest.chmod(0o644)
        self.assertEqual(hashlib.sha256(self.manifest.read_bytes()).hexdigest(),
                         "c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19")
        for name, raw in ((u.SERVICE, installer.SERVICE_UNIT), (u.TIMER, installer.TIMER_UNIT)):
            (self.units / name).write_text(raw)
            (self.units / name).chmod(0o644)
        self.policy = self.root / "policy.json"
        now = int(time.time() * 1000)
        self.policy.write_bytes(encode({"schema": 3, "mode": "reviewed-source-artifact-only",
            "repository": "kmjtechno/kmj-codebridge", "enabled": True, "approvedAt": now - 1000,
            "expiresAt": now + 600000, "maxSequence": 100, "reviewers": ["nskmedia"]}))
        self.policy.chmod(0o644)
        self.state = self.state_dir / "artifact-v3-state.json"
        self.state.write_bytes(encode({"schemaVersion": 1, "phase": "feed_ready",
            "release": {"sequence": 63, "revision": "b" * 40, "manifestSha256": "c" * 64,
                        "archiveSha256": "d" * 64}, "lastCutoverAt": 0, "errorCode": None,
            "policySha256": hashlib.sha256(self.policy.read_bytes()).hexdigest(), "cutoverFence": None}))
        self.state.chmod(0o600)
        self.lock = self.state_dir / "artifact-v3.lock"
        self.lock.touch(mode=0o600)
        self.disabled = self.root / "disabled"
        self.legacy_disabled = self.root / "legacy-disabled"
        self.drain = self.run / "gateway-maintenance"
        self.gateway_lock = self.run / "lock/kmj-codebridge-gateway-release.lock"
        self.live = {"sequence": 62, "revision": "a" * 40, "pid": 820464,
                     "runtime_dir": Path("/fixed/release62")}
        self.timer_active = True
        self.commands = []

        def root_role(st):
            values = {name: getattr(st, name) for name in dir(st) if name.startswith("st_")}
            if st.st_uid == os.getuid():
                values["st_uid"] = 0
            return types.SimpleNamespace(**values)
        fixture_os = types.SimpleNamespace(**vars(os))
        fixture_os.lstat = lambda *args, **kw: root_role(os.lstat(*args, **kw))
        fixture_os.fstat = lambda *args, **kw: root_role(os.fstat(*args, **kw))
        fixture_os.geteuid = lambda: 0
        original_load = u.loaded_module

        def module(raw, filename, name):
            value = original_load(raw, filename, name)
            if filename.name == self.target.name:
                value.os = fixture_os
                value.DISABLED, value.LEGACY_DISABLED = self.disabled, self.legacy_disabled
                value.DRAIN_DIR = self.drain
                value.GATEWAY_LOCK = self.gateway_lock
            else:
                self.assertEqual(filename, self.install / "scripts/production/owner_elite_release.py")
                value.verified_live_release = lambda: dict(self.live)
            return value

        changes = {"INSTALL": self.install, "TARGET": self.target, "MANIFEST": self.manifest,
                   "POLICY": self.policy, "STATE": self.state, "LOCK": self.lock, "UNITS": self.units,
                   "os": fixture_os, "loaded_module": module}
        for name, value in changes.items():
            item = patch.object(u, name, value)
            item.start()
            self.addCleanup(item.stop)
        self.host = u.Host()
        self.host.target, self.host.lock = self.target, self.lock
        self.host.command = self.command

    def command(self, *argv):
        self.commands.append(argv)
        self.assertEqual(argv[0], "/usr/bin/systemctl")
        if argv[1] in ("start", "stop"):
            self.assertEqual(argv[2:], (u.TIMER,))
            self.timer_active = argv[1] == "start"
            return ""
        self.assertEqual(argv[1], "show")
        name = argv[2]
        self.assertIn(name, (u.SERVICE, u.TIMER))
        value = {"Id": name, "LoadState": "loaded", "MainPID": "0", "Job": "",
                 "FragmentPath": str(self.units / name), "DropInPaths": "", "NeedDaemonReload": "no"}
        if name == u.SERVICE:
            value.update(ActiveState="failed", SubState="failed", UnitFileState="static")
        else:
            value.update(ActiveState="active" if self.timer_active else "inactive",
                         SubState="waiting" if self.timer_active else "dead", UnitFileState="enabled")
        return "\n".join(key + "=" + item for key, item in value.items()) + "\n"

    def test_full_host_dry_run_and_apply_preserve_original_policy_and_pending_release(self):
        policy, state = self.policy.read_bytes(), self.state.read_bytes()
        lock_inode = self.lock.stat().st_ino
        self.assertEqual(u.upgrade_transaction(self.host)["status"], "DRY_RUN")
        self.assertFalse(any(command[1] != "show" for command in self.commands))
        self.assertEqual(hashlib.sha256(self.target.read_bytes()).hexdigest(), u.OLD)
        self.assertEqual(u.upgrade_transaction(self.host, apply=True)["status"], "APPLIED")
        self.assertEqual(hashlib.sha256(self.target.read_bytes()).hexdigest(), u.NEW)
        self.assertEqual(self.policy.read_bytes(), policy)
        self.assertEqual(self.state.read_bytes(), state)
        self.assertEqual(self.lock.stat().st_ino, lock_inode)
        self.assertTrue(self.timer_active)

    def test_unknown_dependency_map_or_dependency_fails_before_any_service_command(self):
        for file in (self.manifest, self.install / a.SOURCE_FILES[0]):
            original = file.read_bytes()
            try:
                file.write_bytes(original + b"\n")
                with self.subTest(file=file.name), self.assertRaisesRegex(u.Blocked, "DEPENDENCY"):
                    self.host.plan()
                self.assertEqual(self.commands, [])
            finally:
                file.write_bytes(original)

    def test_later_enrollment_dependency_map_is_not_accepted_by_historical_upgrade(self):
        installer = load("v3_later_fixture_installer", "owner_install_elite_artifact_release_v3.py")
        current = encode({name: installer.FILES[name] for name in a.SOURCE_FILES})
        self.assertNotEqual(current, self.manifest.read_bytes())
        self.manifest.write_bytes(current)
        with self.assertRaisesRegex(u.Blocked, "DEPENDENCY_MAP_CHANGED"):
            self.host.plan()
        self.assertEqual(self.commands, [])

    def test_existing_owner_pause_drain_or_gateway_lock_is_preserved(self):
        for file in (self.disabled, self.legacy_disabled, self.drain, self.gateway_lock):
            file.touch(mode=0o600)
            try:
                with self.subTest(file=file.name), self.assertRaisesRegex(u.Blocked, "RELEASE_FENCE_PRESENT"):
                    self.host.plan()
                self.assertTrue(file.exists())
                self.assertEqual(self.commands, [])
            finally:
                file.unlink()

    def test_plan_to_flock_inode_replacement_is_not_adopted(self):
        original = self.root / "prior.lock"
        real_lock = u.existing_lock
        def substituted(path):
            path.rename(original)
            path.touch(mode=0o600)
            return real_lock(path)
        with patch.object(u, "existing_lock", substituted), self.assertRaisesRegex(u.Blocked, "GUARDS_CHANGED"):
            u.upgrade_transaction(self.host, apply=True)
        self.assertTrue(original.exists())
        self.assertTrue(self.lock.exists())
        self.assertNotEqual(original.stat().st_ino, self.lock.stat().st_ino)
        self.assertEqual(hashlib.sha256(self.target.read_bytes()).hexdigest(), u.OLD)
        self.assertFalse(any(command[1] != "show" for command in self.commands))

    def test_noop_tick_after_timer_restore_can_leave_service_quiescent_successfully(self):
        real_command = self.host.command
        def success_after_restore(*argv):
            raw = real_command(*argv)
            if (argv[1:3] == ("show", u.SERVICE) and self.timer_active
                    and hashlib.sha256(self.target.read_bytes()).hexdigest() == u.NEW):
                return raw.replace("ActiveState=failed", "ActiveState=inactive").replace("SubState=failed", "SubState=dead")
            return raw
        self.host.command = success_after_restore
        self.assertEqual(u.upgrade_transaction(self.host, apply=True)["status"], "APPLIED")
        self.assertTrue(self.timer_active)
        self.assertEqual(hashlib.sha256(self.target.read_bytes()).hexdigest(), u.NEW)


if __name__ == "__main__":
    unittest.main()
