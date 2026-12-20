"""Hermetic checks against the exact readback package shipped by CodeBridge."""
import hashlib
import runpy
import sys
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts" / "production"
sys.path.insert(0, str(SCRIPTS))
import elite_public_receipt_refresh as public  # noqa: E402

SHA = "a"*40
PREV = "platform-" + "b"*12
GOOD = "HTTP/2 200\r\nX-KMJ-Deploy-SHA: " + SHA + "\r\n\r\n"
FORM = ('<form method="post" action="/contact-sales">'
        '<input name="_token" value="private"><input name="reference" value="private">'
        '<select name="product"></select><input name="email"><textarea name="details"></textarea>'
        '<input name="consent"><button type="submit">Send</button></form>')


class TestRefresh(unittest.TestCase):
    def test_upgrade_only_replaces_exact_previous_helper_and_preserves_rollback(self):
        import owner_install_public_receipt_refresh as setup
        from types import SimpleNamespace
        import os
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "helper"
            root.mkdir(mode=0o700)
            unit = Path(temp) / "example.service"
            unit.write_bytes(setup.UNIT_BYTES)
            deployed = root / setup.HELPER
            deployed.write_bytes(b"old")
            old = hashlib.sha256(b"old").hexdigest()
            new = Path(public.__file__).read_bytes()
            lstat = Path.lstat
            def fake_owner(path):
                st = lstat(path)
                return SimpleNamespace(st_uid=0, st_mode=st.st_mode, st_size=st.st_size, st_nlink=st.st_nlink)
            os.chmod(unit, 0o600)
            os.chmod(deployed, 0o600)
            with patch.object(Path, "lstat", fake_owner), patch.multiple(
                    setup, ROOT=root, UNIT=unit, PREVIOUS_DIGEST=old):
                setup.upgrade(new, False)
                self.assertEqual(list(root.iterdir()), [deployed])
                with self.assertRaises(ValueError):
                    setup.upgrade(b"wrong", True)
                deployed.write_bytes(b"drift")
                with self.assertRaises(ValueError):
                    setup.upgrade(new, True)
                deployed.write_bytes(b"old")
                unit.write_bytes(b"other")
                with self.assertRaises(ValueError):
                    setup.upgrade(new, True)
                unit.write_bytes(setup.UNIT_BYTES)
                setup.upgrade(new, True)
                self.assertEqual(deployed.read_bytes(), new)
                self.assertEqual((root / (setup.HELPER + ".previous")).read_bytes(), b"old")
                with self.assertRaises(ValueError):
                    setup.upgrade(new, True)

    def setUp(self):
        self.writes = []

    def test_installer_and_closure_agree(self):
        installer = runpy.run_path(str(SCRIPTS / "owner_install_public_receipt_refresh.py"))
        self.assertEqual(installer["DIGEST"], hashlib.sha256(Path(public.__file__).read_bytes()).hexdigest())
        source = runpy.run_path(str(SCRIPTS / "owner_install_receipt_readback.py"))["decoded"]()
        self.assertEqual(public.PINS, {k: hashlib.sha256(v).hexdigest() for k, v in source.items()})

    def test_exact_origin_and_edge(self):
        calls = []
        def fetch(route, local):
            calls.append((route, local))
            return "200", GOOD
        self.run_refresh(fetch)
        self.assertEqual(calls, [(r, local) for local in (True, False)
                                for r in ("/", "/products", "/login", "/contact-sales")])
        self.assertEqual([r["kind"] for r in self.writes], ["staging-origin", "public-qa"])
        self.assertNotIn("private", str(self.writes))

    def run_refresh(self, fetch, stage=lambda: SHA):
        def validate(sha, headers, status):
            if (sha, headers, status) != (SHA, GOOD, "200"):
                raise ValueError("bad route")
        public.refresh(lambda: SHA, lambda: PREV, fetch, validate, self.writes.append, stage=stage)

    def test_no_write_on_either_failure(self):
        for local in (True, False):
            for code in ("404", "301", "503"):
                def fetch(route, origin):
                    return (code if origin == local and route == "/contact-sales" else "200"), GOOD
                with self.assertRaises(ValueError):
                    self.run_refresh(fetch)
                self.assertFalse(self.writes)

    def test_pointer_changes_after_probe(self):
        stages = iter([SHA, "c"*40])
        with self.assertRaises(ValueError):
            self.run_refresh(lambda *_: ("200", GOOD), lambda: next(stages))
        self.assertFalse(self.writes)

    def test_sales_form_is_required_and_never_submitted(self):
        for body in (FORM, FORM.replace('action="/', 'action="' + public.ORIGIN + '/'),
                     "not found", FORM.replace('name="consent"', ''),
                     FORM.replace('method="post"', 'method="get"'),
                     FORM.replace('action="/', 'action="https://other.invalid/'),
                     FORM.replace('name="_token"', ''), '<!--' + FORM + '-->'):
            with self.subTest(length=len(body)), patch.object(public, 'fixed',
                    return_value=GOOD + body + "KMJ_HTTP_STATUS=200") as command:
                if body in (FORM, FORM.replace('action="/', 'action="' + public.ORIGIN + '/')):
                    self.assertEqual(public.probe("/contact-sales", True), ("200", GOOD))
                else:
                    with self.assertRaises(ValueError):
                        public.probe("/contact-sales", True)
                args = command.call_args.args[0]
                self.assertIn("staging.kmjtechno.com:443:127.0.0.1", args)
                self.assertEqual(args[-1], public.ORIGIN + "/contact-sales")
                self.assertFalse(set(args) & {"--location", "--insecure", "--data", "-k", "-L", "-d"})

    def test_route_scope(self):
        with patch.object(public, 'fixed') as cmd:
            with self.assertRaises(ValueError):
                public.probe("/operator", False)
            cmd.assert_not_called()


if __name__ == "__main__":
    unittest.main()
