"""Source pins and owner migration orchestration, no live host operations."""
import contextlib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "migration", ROOT / "owner_upgrade_elite_v3_supervisor_observer.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Fixture:
    class Blocked(Exception):
        pass

    def __init__(self):
        self.calls = []
        self.target = Path("fixture/controller.py")
        self.lock = Path("fixture/lock")
        self.old = {"data": b"old"}
        self.new = {"data": b"new"}
        self.baseline = {"qualification": {"state": "EXACT_PREDECESSOR"},
                         "target": self.old, "timerActive": True}
        self.fail_restore = False

    @contextlib.contextmanager
    def existing_lock(self, lock):
        self.calls.append("lock")
        yield lambda: self.calls.append("held")

    def verify(self, baseline, expected, paused):
        self.calls.append("paused" if paused else "running")

    def require_no_prior_stage(self):
        self.calls.append("no-stage")

    def acquire(self):
        self.calls.append("signer-acquire")

    def release(self):
        self.calls.append("signer-release")

    def stop_timer(self):
        self.calls.append("stop")

    def restore_timer(self, baseline):
        self.calls.append("restore")
        if self.fail_restore:
            raise RuntimeError("timer uncertain")


class Exclusion:
    def __init__(self, fixture):
        self.fixture = fixture

    def acquire(self):
        self.fixture.acquire()

    def verify(self):
        self.fixture.calls.append("signer-held")

    def release(self):
        self.fixture.release()


class MigrationTests(unittest.TestCase):
    def test_exact_source_pins(self):
        for name, expected in m.PINS.items():
            self.assertEqual(m.digest((ROOT / name).read_bytes()), expected)

    def test_owner_confirmation_and_fixed_host_required(self):
        for argv in (["--apply"], ["--path", "/tmp"], ["--apply", m.CONFIRM, "--force"]):
            with self.assertRaisesRegex(m.Blocked, "EXPLICIT_OWNER_CONFIRM"):
                m.main(argv)
        with patch.object(m.sys, "platform", "win32"):
            with self.assertRaisesRegex(m.Blocked, "OWNER_HOST_REQUIRED"):
                m.main([])

    def run_fixture(self, fixture, state="REPLACEMENTS_VERIFIED", fail=False):
        def transaction(helper, target, before, candidate, check):
            fixture.calls.append("transaction")
            if fail:
                raise RuntimeError("uncertain transaction")
            result = fixture.new if state == "REPLACEMENTS_VERIFIED" else fixture.old
            check(result)
            return {"state": state, "target": result, "backup": Path("fixture")}
        return m.run_fenced(fixture, fixture, fixture.baseline, b"new",
                            Exclusion(fixture), transaction)

    def test_success_and_rollback_restore_timer_before_unlock(self):
        for state in ("REPLACEMENTS_VERIFIED", "ROLLED_BACK"):
            f = Fixture()
            self.assertEqual(self.run_fixture(f, state)["state"], state)
            self.assertLess(f.calls.index("signer-acquire"), f.calls.index("stop"))
            self.assertLess(f.calls.index("stop"), f.calls.index("transaction"))
            self.assertLess(f.calls.index("restore"), f.calls.index("signer-release"))

    def test_uncertain_transaction_retains_fence_and_paused_timer(self):
        f = Fixture()
        with self.assertRaisesRegex(RuntimeError, "uncertain transaction"):
            self.run_fixture(f, fail=True)
        self.assertNotIn("restore", f.calls)
        self.assertNotIn("signer-release", f.calls)

    def test_timer_busy_only_recheck(self):
        f = Fixture()
        calls = []
        def probe():
            calls.append("probe")
            if len(calls) == 1:
                raise f.Blocked("V3_UPGRADE_SERVICE_BUSY")
            return "idle"
        self.assertEqual(m.recheck_idle(f, probe, sleep=lambda _: None), "idle")
        self.assertEqual(len(calls), 2)
        for reason in ("V3_UPGRADE_GUARDS_CHANGED", "V3_UPGRADE_SERVICE_BUSY"):
            def blocked():
                raise f.Blocked(reason)
            with self.assertRaisesRegex(f.Blocked, reason):
                m.recheck_idle(f, blocked, sleep=lambda _: None, attempts=2)

    def test_uncertain_timer_restore_does_not_release_fence(self):
        f = Fixture()
        f.fail_restore = True
        with self.assertRaisesRegex(RuntimeError, "timer uncertain"):
            self.run_fixture(f)
        self.assertNotIn("signer-release", f.calls)


if __name__ == "__main__":
    unittest.main()
