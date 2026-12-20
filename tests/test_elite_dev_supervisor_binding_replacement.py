"""Offline exact unit bytes and hardening regressions."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


p = load("replacement", "elite_dev_supervisor_binding_replacement.py")
r = load("renderer", "render-elite-dev-supervisor-units.py")


class ReplacementTests(unittest.TestCase):
    def setUp(self):
        self.node = p.NODES[0]
        self.before = {name: value.encode() for name, value in
                       r.render_units("a" * 40, self.node, "0.3.2").items()}

    def plan(self, renderer=r, revision="b" * 40, version="0.3.3"):
        return p.plan(renderer, self.before, "0.3.2", "a" * 40,
                      version, revision, self.node)

    def test_only_runtime_lines_change_and_both_releases_protected(self):
        result = self.plan()
        self.assertEqual(result["unit"], p.SERVICE)
        self.assertEqual(result["replacement"],
                         r.render_units("b" * 40, self.node, "0.3.3")[p.SERVICE].encode())
        self.assertEqual(len(result["protectedRuntimeDirectories"]), 2)
        self.assertFalse(result["socketChanged"])
        self.assertFalse(result["changesApplied"])

    def test_drifted_hardening_or_socket_rejected(self):
        for name in (p.SERVICE, p.SOCKET):
            original = self.before[name]
            self.before[name] += b"# unexpected owner change\n"
            with self.assertRaisesRegex(ValueError, "EXISTING_UNIT_DRIFT"):
                self.plan()
            self.before[name] = original

    def test_changed_candidate_hardening_rejected(self):
        class AlteredRenderer:
            @staticmethod
            def render_units(revision, node, version):
                units = r.render_units(revision, node, version)
                if revision == "b" * 40:
                    units[p.SERVICE] = units[p.SERVICE].replace("PrivateNetwork=yes",
                                                               "PrivateNetwork=no")
                return units

        with self.assertRaisesRegex(ValueError, "HARDENING_CHANGED"):
            self.plan(AlteredRenderer)

    def test_same_identity_noop_and_prefix_collision_rejected(self):
        self.assertEqual(self.plan(revision="a" * 40, version="0.3.2")["state"],
                         "ALREADY_CONFIGURED")
        with self.assertRaisesRegex(ValueError, "IDENTITY_COLLISION"):
            self.plan(revision="a" * 12 + "b" * 28, version="0.3.2")


if __name__ == "__main__":
    unittest.main()
