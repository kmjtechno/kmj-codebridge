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
        self.assertEqual(m.HELPER_BLOB, "d62ab1a0c2f03eb92268e2be9f415c5925f0ad52")
        self.assertTrue(m.SOURCE_RE.fullmatch("0.3.2-a2e1831aecfc"))
        self.assertFalse(m.SOURCE_RE.fullmatch("0.3.2-invalid"))
        self.assertEqual([r[0] for r in m.UNITS], ["PRODUCTION", "DEVELOPMENT"])
        self.assertEqual(m.UNITS[1][-1], ("kmjdev",))
        self.assertEqual(len(m.HELPER_BLOB), 40)

    def test_no_permission_bypass_in_unit(self):
        source = m.RELEASES / "0.3.2-a2e1831aecfc"
        unit = m.content(source).decode()
        self.assertIn("WorkingDirectory=" + str(source), unit)
        self.assertIn("ExecStart=\nExecStart=" + m.cmd(source), unit)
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
                source = m.RELEASES / "0.3.2-a2e1831aecfc"
                self.assertEqual(
                    m.inventory("kmj-codebridge-dev-supervisor.service", source), folder)
                with self.assertRaisesRegex(m.Blocked, "DROPIN_DIRECTORY_MISSING"):
                    m.inventory("kmj-codebridge-dev-supervisor.service", source, aligned=True)
                with self.assertRaisesRegex(m.Blocked, "DROPIN_DIRECTORY_MISSING"):
                    m.inventory("kmj-codebridge-supervisor.service", source)

    def test_reject_unsigned_current_pointer_before_host_mutation(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import stat
        with patch.object(m.os, "lstat",
                          return_value=SimpleNamespace(st_mode=stat.S_IFLNK | 0o777, st_uid=0)):
            with patch.object(m.os, "readlink", return_value="../../tmp/fake"):
                with self.assertRaisesRegex(m.Blocked, "CURRENT_LINK_UNEXPECTED"):
                    m.attest_signed_source()
        with patch.object(m.os, "lstat",
                          return_value=SimpleNamespace(st_mode=stat.S_IFLNK | 0o777, st_uid=1000)):
            with self.assertRaisesRegex(m.Blocked, "CURRENT_LINK_NOT_ROOT_OWNED"):
                m.attest_signed_source()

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


    def test_explicit_rollback_requires_fresh_readback_before_success(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest.mock import patch
        revision = "a2e1831aecfc" + "0" * 28
        source = m.RELEASES / ("0.3.2-" + revision[:12])
        data = m.content(source)
        prior = {
            role: {"source": source, "folder": Path("/fixture") / role,
                   "unit": {k: "safe" for k in m.FROZEN}
                   | {"ActiveState": "inactive", "MainPID": "0"},
                   "socket": {"state": "active"}}
            for role in ("PRODUCTION", "DEVELOPMENT")
        }
        for fail in (False, True):
            output = StringIO()
            def root_read(path, cap):
                if path.name == ".codebridge-release.json":
                    return ('{"revision":"' + revision + '"}').encode()
                return data
            postflight = m.Blocked("V3_RESTORE_UNVERIFIED") if fail else prior
            with patch.object(m, "preflight", side_effect=[prior, prior, postflight]) as pre, \
                 patch.object(m, "root_read", side_effect=root_read), \
                 patch.object(m, "remove_ours") as remove, \
                 patch.object(m, "systemctl") as reload, redirect_stdout(output):
                if fail:
                    with self.assertRaisesRegex(m.Blocked, "RESTORE_UNVERIFIED"):
                        m.main(["--rollback", m.UNDO])
                else:
                    self.assertEqual(m.main(["--rollback", m.UNDO]), 0)
            self.assertEqual(pre.call_count, 3)
            self.assertEqual(pre.call_args.kwargs, {"expected_revision": revision})
            self.assertEqual(remove.call_count, 2)
            reload.assert_called_once_with(["daemon-reload"])
            if fail:
                self.assertIn("V3_SUPERVISOR_ROLLBACK=REVIEW_REQUIRED", output.getvalue())
                self.assertNotIn("KNOWN_CONFIG_ROLLBACK", output.getvalue())
            else:
                self.assertIn("V3_SUPERVISOR_ROLLBACK_READBACK=PASS", output.getvalue())
                self.assertIn("V3_SUPERVISOR_PROCESS_RPC=NOT_ATTESTED", output.getvalue())


if __name__ == "__main__":
    unittest.main()
