import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[1] / "scripts/production/owner_rollover_elite_v3_supervisors.py"
spec = importlib.util.spec_from_file_location("rollover", FILE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class RolloverTest(unittest.TestCase):
    def test_monotonic_unique_dropins(self):
        r = "a" * 40
        first = m.drop_name(105, r)
        second = m.drop_name(106, "b" * 40)
        self.assertLess(m.LEGACY, first)
        self.assertLess(first, second)
        self.assertTrue(m.predecessor_name_valid(first, 105, r))
        self.assertFalse(m.predecessor_name_valid(first, 106, r))
        self.assertFalse(m.predecessor_name_valid(first, 105, "b" * 40))
        self.assertFalse(m.predecessor_name_valid("99-unknown.conf", 105, r))

    def test_invalid_identity(self):
        for seq, rev in [(True, "a"*40), (0, "a"*40), (100000, "a"*40),
                         (1, "../bad"), (1, "A"*40)]:
            with self.assertRaisesRegex(ValueError, "IDENTITY_INVALID"):
                m.drop_name(seq, rev)

    def test_no_owner_apply_without_explicit_confirmation(self):
        with patch.object(m, "lock_existing") as lock:
            for args in (["--apply"], ["--rollback"], ["--force"]):
                with self.assertRaisesRegex(ValueError, "EXPLICIT_ARGUMENTS_REQUIRED"):
                    m.run(args)
            lock.assert_not_called()

    def test_mixed_predecessor_and_dropin_refused(self):
        from types import SimpleNamespace
        a = "/opt/kmj-codebridge-stable/releases/0.3.2-" + "a"*12
        b = "/opt/kmj-codebridge-stable/releases/0.3.2-" + "b"*12
        fixed = SimpleNamespace(UNITS=[("p", "p", "p", ()), ("d", "d", "d", ())],
                                OLD=__import__("re").compile(r"/opt/kmj-codebridge-stable/releases/0\.3\.2-[a-f0-9]{12}"))
        with patch.object(fixed, "show", create=True, side_effect=[
            {"WorkingDirectory": a}, {"WorkingDirectory": b}
        ]):
            with self.assertRaisesRegex(ValueError, "MIXED_BINDINGS"):
                m.snapshot(fixed)
        with patch.object(fixed, "show", create=True, side_effect=[
            {"WorkingDirectory": a, "DropInPaths": "/etc/a.conf"},
            {"WorkingDirectory": a, "DropInPaths": "/etc/b.conf"}
        ]):
            with self.assertRaisesRegex(ValueError, "MIXED_DROPINS"):
                m.snapshot(fixed)


if __name__ == "__main__":
    unittest.main()
