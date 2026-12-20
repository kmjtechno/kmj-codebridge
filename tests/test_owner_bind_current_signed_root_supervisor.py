"""Offline binding plan regression tests: never touch systemd."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "binding", ROOT / "owner_bind_current_signed_root_supervisor.py")
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class BindingTests(unittest.TestCase):
    def setUp(self):
        self.cwd = str(b.BASE / ("0.3.2-" + "a" * 12))
        self.exe = str(b.BASE / ("0.3.2-" + "b" * 12))
        self.new = str(b.BASE / ("0.3.2-" + "c" * 12))
        self.fields = {"Id": b.UNIT, "LoadState": "loaded", "Type": "simple",
                       "User": "root", "Group": "root", "ActiveState": "inactive",
                       "MainPID": "0", "Job": "0", "NeedDaemonReload": "no",
                       "FragmentPath": str(b.UNIT_FILE), "WorkingDirectory": self.cwd,
                       "ExecStart": "{ argv[]=" + b.argv(self.exe) + " ; }"}

    def test_repairs_both_bindings_in_one_fixed_override(self):
        result = b.read_plan(self.fields, ["zzzzzzz-kmj-signed50-supervisor.conf"],
                             None, self.new)
        self.assertEqual(result, b.render(self.new))
        self.assertIn(("WorkingDirectory=" + self.new).encode(), result)
        self.assertIn(b.argv(self.new).encode(), result)

    def test_refuses_active_or_unknown_override(self):
        with self.assertRaisesRegex(b.Blocked, "NOT_IDLE"):
            b.read_plan({**self.fields, "ActiveState": "active"}, [], None, self.new)
        with self.assertRaisesRegex(b.Blocked, "LATER_OVERRIDE"):
            b.read_plan(self.fields, ["zzzzzzzzz-other.conf"], None, self.new)
        with self.assertRaisesRegex(b.Blocked, "MANAGED_DROPIN_DRIFT"):
            b.read_plan(self.fields, [b.DROP.name], b.render(self.cwd), self.new)

    def test_reuses_only_exact_previous_managed_binding(self):
        self.fields["ExecStart"] = "{ argv[]=" + b.argv(self.cwd) + " ; }"
        self.assertEqual(b.read_plan(self.fields, [b.DROP.name],
                                     b.render(self.cwd), self.new), b.render(self.new))

    def test_rejects_unsigned_paths_and_extra_arguments(self):
        with self.assertRaisesRegex(b.Blocked, "RUNTIME_INVALID"):
            b.render("/tmp/runtime")
        self.fields["ExecStart"] = "{ argv[]=" + b.argv(self.exe) + " --extra ; }"
        with self.assertRaisesRegex(b.Blocked, "EXEC_UNVERIFIED"):
            b.read_plan(self.fields, [], None, self.new)


if __name__ == "__main__":
    unittest.main()
