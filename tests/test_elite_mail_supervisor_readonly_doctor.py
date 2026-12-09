"""Hermetic read-only Mail root Supervisor structural doctor regressions."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[1] / "scripts/production/elite-mail-supervisor-readonly-doctor.py"
spec = importlib.util.spec_from_file_location("mail_supervisor_doctor", FILE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def observed():
    return {
        "host": "KMJ-elite",
        "root": True,
        "agents": [
            {"name": m.AGENTS[0], "LoadState": "loaded", "ActiveState": "active",
             "User": "kmjmail", "Group": "kmjmail"},
            {"name": m.AGENTS[1], "LoadState": "not-found", "ActiveState": "inactive",
             "User": "", "Group": ""},
        ],
        "supervisor_service": {"LoadState": "loaded", "User": "root", "Group": "root"},
        "supervisor_socket_unit": {"LoadState": "loaded", "ActiveState": "active"},
        "parent": {"uid": 0, "gid": 0, "mode": 0o711, "directory": True,
                   "socket": False, "nlink": 1},
        "socket": {"uid": 1902, "gid": 1902, "mode": 0o600, "directory": False,
                   "socket": True, "nlink": 1},
    }

def inspect(snapshot):
    with patch.object(m.pwd, "getpwnam", return_value=SimpleNamespace(pw_uid=1902)), \
         patch.object(m.grp, "getgrnam", return_value=SimpleNamespace(gr_gid=1902)):
        return m.evaluate(snapshot)

class Doctor(TestCase):
    def test_exact_agent_and_socket_is_structurally_verified_only(self):
        d = inspect(observed())
        self.assertTrue(d["local_structure_observed"])
        self.assertEqual(d["selected_agent_unit"], m.AGENTS[0])
        self.assertEqual(d["blockers"], [])
        for field in ("root_source_exact_sha_and_signature_attested",
                      "mail_supervisor_rpc_authenticated", "public_mail_release_approved",
                      "native_public_certificate_bound", "external_delivery_proven",
                      "allows_supervisor_install", "allows_postfix_stop",
                      "allows_native_public_cutover", "host_mutation"):
            self.assertFalse(d[field], field)
    def test_missing_socket_or_unit_fails_closed(self):
        for field in ("socket", "parent", "supervisor_service", "supervisor_socket_unit"):
            x = observed(); x[field] = None
            with self.subTest(field=field):
                self.assertFalse(inspect(x)["local_structure_observed"])
    def test_cross_project_root_or_ambiguous_agent_rejected(self):
        x = observed(); x["agents"][0]["User"] = "root"
        self.assertFalse(inspect(x)["local_structure_observed"])
        x = observed(); x["agents"][1] = dict(x["agents"][0], name=m.AGENTS[1])
        self.assertFalse(inspect(x)["local_structure_observed"])
    def test_parent_permissions_and_socket_acl_rejected(self):
        for field,value in (("uid",1902),("mode",0o777),("directory",False)):
            x = observed(); x["parent"][field] = value
            self.assertFalse(inspect(x)["local_structure_observed"], field)
        for field,value in (("uid",0),("gid",0),("mode",0o660),("socket",False),
                            ("nlink",2)):
            x = observed(); x["socket"][field] = value
            self.assertFalse(inspect(x)["local_structure_observed"], field)
    def test_wrong_hostname_or_root_denied(self):
        x = observed(); x["host"] = "google-vps1"
        self.assertFalse(inspect(x)["local_structure_observed"])
        x = observed(); x["root"] = False
        self.assertFalse(inspect(x)["local_structure_observed"])
    def test_unknown_agent_unit_and_arbitrary_unit_query_denied(self):
        x = observed(); x["agents"][0]["name"] = "kmj-main-platform"
        with self.assertRaisesRegex(m.Refused,"AGENT_SCOPE"): inspect(x)
        with self.assertRaisesRegex(m.Refused,"UNIT_SCOPE"):
            m.show("postfix.service")
    def test_readonly_scope_never_runs_mutating_or_network_command(self):
        source = FILE.read_text()
        for string in ("systemctl start", "systemctl restart", "systemctl enable",
                       "systemctl stop", "os.chmod(", "os.chown(",
                       "os.unlink(", "shutil.rmtree(", "socket.connect(",
                       "subprocess.Popen(", "shell=True", "sudo "):
            self.assertNotIn(string, source)
    def test_observation_schema_rejects_extra_keys(self):
        x = observed(); x["environment"] = "secret=example"
        with self.assertRaisesRegex(m.Refused,"OBSERVATION_SCOPE"): inspect(x)

if __name__ == "__main__":
    main()
