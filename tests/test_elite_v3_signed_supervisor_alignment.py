import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "scripts/production/owner_align_elite_v3_supervisors_4c7d.py"
spec = importlib.util.spec_from_file_location("signed_v3_align", FILE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class AlignmentTest(unittest.TestCase):
    def test_exact_immutable_scope(self):
        self.assertEqual(m.REV, "4c7d013c8f2e7ba89f96012270162e0f08890740")
        self.assertEqual([r[0] for r in m.UNITS], ["PRODUCTION", "DEVELOPMENT"])
        self.assertEqual(m.UNITS[1][-1], ("kmjdev",))
        self.assertEqual(len(m.HELPER_BLOB), 40)
        self.assertEqual(len(m.CLI_BLOB), 40)
        self.assertEqual(len(m.SUP_BLOB), 40)

    def test_no_permission_bypass_in_unit(self):
        unit = m.content().decode()
        self.assertIn("WorkingDirectory=" + str(m.SOURCE), unit)
        self.assertIn("ExecStart=\nExecStart=" + m.cmd(m.SOURCE), unit)
        for item in ("User=", "Group=", "Environment=", "CapabilityBoundingSet",
                     "SocketMode=", "NoNewPrivileges="):
            self.assertNotIn(item, unit)

    def test_fail_before_mutation_if_unconfirmed(self):
        for args in (["--apply"], ["--rollback"], ["--force"],
                     ["--apply", m.UNDO], ["--rollback", m.CONFIRM]):
            with self.assertRaisesRegex(m.Blocked, "EXPLICIT_ARGUMENTS_REQUIRED"):
                m.main(args)

    def test_dev_absent_dropin_directory_is_normal_signed_baseline(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import stat
        folder = Path("/etc/systemd/system/kmj-codebridge-dev-supervisor.service.d")
        original = m.os.lstat
        def read_stat(p):
            if p == folder.parent:
                return SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
            return original(p)
        with patch.object(m.os, "lstat", side_effect=read_stat):
            with patch.object(m.os.path, "lexists", return_value=False):
                self.assertEqual(
                    m.inventory("kmj-codebridge-dev-supervisor.service"), folder)
                with self.assertRaisesRegex(m.Blocked, "DROPIN_DIRECTORY_MISSING"):
                    m.inventory("kmj-codebridge-dev-supervisor.service", aligned=True)
                with self.assertRaisesRegex(m.Blocked, "DROPIN_DIRECTORY_MISSING"):
                    m.inventory("kmj-codebridge-supervisor.service")

    def test_protected_policy_and_process_changes_are_not_silent(self):
        a = {"PRODUCTION": {"unit": {k: "safe" for k in m.FROZEN}
             | {"ActiveState": "inactive", "MainPID": "0"}, "socket": {"s":"ok"}}}
        b = {"PRODUCTION": {"unit": dict(a["PRODUCTION"]["unit"]),
             "socket": {"s":"ok"}}}
        m.unchanged(a, b)
        for key in m.FROZEN:
            b["PRODUCTION"]["unit"][key] = "changed"
            with self.assertRaisesRegex(m.Blocked, "PROTECTED_SERVICE_POLICY_CHANGED"):
                m.unchanged(a, b)
            b["PRODUCTION"]["unit"][key] = "safe"
        b["PRODUCTION"]["unit"]["MainPID"] = "34"
        with self.assertRaisesRegex(m.Blocked, "PROCESS_OR_SOCKET_CHANGED"):
            m.unchanged(a, b)

if __name__ == "__main__":
    unittest.main()
