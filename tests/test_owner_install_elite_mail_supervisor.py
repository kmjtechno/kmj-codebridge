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

    def test_safe_owner_diagnostics_never_export_untrusted_details(self):
        for code in ("ELITE_ROOT_REQUIRED", "SIGNED_RELEASE_NOT_CURRENT",
                     "MAIL_AGENT_SIGNED_RUNTIME_MISMATCH",
                     "MAIL_AGENT_ENROLLMENT_MISMATCH",
                     "MAIL_SOCKET_ACL_INVALID", "MAIL_PRIVATE_RPC_FAILED"):
            self.assertIn(code, m.PUBLIC_BLOCKERS)
            self.assertEqual(m.public_blocker(m.Blocked(code)), code)
        for error in (m.Blocked("SECRET_ROOT_TOKEN=visible"),
                      m.Blocked("/etc/kmj-mail-engine/privkey.pem"),
                      m.Blocked("MAIL_UNREVIEWED_CODE"),
                      m.Blocked({"private": "data"}),
                      ValueError("unexpected secrets"),
                      RuntimeError("MAIL_AGENT_NOT_UNIQUE")):
            self.assertEqual(m.public_blocker(error), "OWNER_REVIEW_REQUIRED")
        self.assertEqual(m.public_blocker(m.Blocked()), "OWNER_REVIEW_REQUIRED")


if __name__ == "__main__":
    unittest.main()
