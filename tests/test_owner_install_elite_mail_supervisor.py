import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "installer", ROOT / "scripts/production/owner_install_elite_mail_supervisor.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class InstallerTests(unittest.TestCase):
    def test_fixed_socket_profile_and_root_without_caps(self):
        units = m.render(m.RELEASES / ("0.3.2-" + "a" * 12), "kmjmail", "kmjmail")
        self.assertEqual(set(units), {m.SERVICE_UNIT, m.SOCKET_UNIT})
        svc, sock = units[m.SERVICE_UNIT], units[m.SOCKET_UNIT]
        for item in (b"User=root", b"Group=root", b"CapabilityBoundingSet=\n",
                     b"PrivateNetwork=yes", b"ProtectSystem=strict",
                     b"KMJ_CODEBRIDGE_SUPERVISOR_PROFILE=mail-elite"):
            self.assertIn(item, svc)
        for item in (b"SocketUser=kmjmail", b"SocketGroup=kmjmail",
                     b"SocketMode=0600", b"DirectoryMode=0711",
                     b"ListenStream=/run/kmj-codebridge-mail/supervisor.sock"):
            self.assertIn(item, sock)

    def test_untrusted_principals_and_runtime_refused(self):
        source = m.RELEASES / ("0.3.2-" + "a" * 12)
        for name in ("root", "x\nExecStart=bad", "a b"):
            with self.assertRaises(m.Blocked):
                m.render(source, name, "kmjmail")
        with self.assertRaises(m.Blocked):
            m.render(Path("/tmp/checkout"), "kmjmail", "kmjmail")


if __name__ == "__main__":
    unittest.main()
