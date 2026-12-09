"""Signed admission composition tests with a fake historical verifier."""
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "signed_pair", ROOT / "elite_dev_supervisor_signed_runtime_pair.py")
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class Installer:
    STATIC, RELEASES, CURRENT = p.STATIC, p.BASE, p.CURRENT

    def __init__(self):
        self.files = {}
        self.events = []
        self.add("a" * 40, 10, "0.3.2")
        self.add("b" * 40, 11, "0.3.3")

    def add(self, revision, sequence, version):
        archive = b"archive-" + revision.encode()
        stem = f"kmj-codebridge-{version}-{revision[:12]}"
        manifest = {"schema": 1, "version": version, "revision": revision,
                    "sequence": sequence, "sha256": hashlib.sha256(archive).hexdigest()}
        location = p.STATIC / revision
        self.files[location / "release-manifest.json"] = json.dumps({
            **manifest, "bytes": len(archive)}).encode()
        self.files[location / "release-manifest.sig"] = b"signature"
        self.files[location / (stem + ".tar.gz")] = archive
        self.files[p.BASE / f"{version}-{revision[:12]}" / ".codebridge-release.json"] = (
            json.dumps(manifest).encode())

    def root_file(self, path, limit):
        return self.files[path]

    def manifest_identity(self, raw, revision):
        manifest = json.loads(raw)
        assert manifest["revision"] == revision
        stem = f"kmj-codebridge-{manifest['version']}-{revision[:12]}"
        return manifest, stem, stem + ".tar.gz"

    def verify_signature(self, raw, signature):
        if signature != b"signature":
            raise ValueError("signature invalid")
        self.events.append("signature")

    def verify_archive_tree(self, source, archive, stem):
        self.events.append("tree")


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.installer = Installer()
        self.old = str(p.BASE / ("0.3.2-" + "a" * 12))
        self.new = p.BASE / ("0.3.3-" + "b" * 12)

    def pair(self, old="a" * 40, new="b" * 40, configured=None, current=None):
        with patch.object(Path, "is_symlink", return_value=True), \
                patch.object(Path, "resolve", return_value=current or self.new):
            return p.signed_pair(self.installer, old, new, configured or self.old)

    def test_both_runtime_trees_verified_and_retained(self):
        result = self.pair()
        self.assertEqual(self.installer.events, ["signature", "tree", "signature", "tree"])
        self.assertEqual(result["protectedRuntimeDirectories"], [self.old, str(self.new)])
        self.assertFalse(result["fleetVerified"])

    def test_predecessor_signature_failure_blocks(self):
        self.installer.files[p.STATIC / ("a" * 40) / "release-manifest.sig"] = b"bad"
        with self.assertRaisesRegex(ValueError, "signature invalid"):
            self.pair()
        self.assertEqual(self.installer.events, [])

    def test_candidate_archive_and_marker_mismatch_block(self):
        archive = p.STATIC / ("b" * 40) / ("kmj-codebridge-0.3.3-" + "b" * 12 + ".tar.gz")
        original = self.installer.files[archive]
        self.installer.files[archive] = b"tampered"
        with self.assertRaisesRegex(ValueError, "SIGNED_ARCHIVE_MISMATCH"):
            self.pair()
        self.installer.files[archive] = original
        marker = self.new / ".codebridge-release.json"
        self.installer.files[marker] = b"{}"
        with self.assertRaisesRegex(ValueError, "RELEASE_MARKER_MISMATCH"):
            self.pair()

    def test_wrong_configured_or_current_and_nonadvancing_sequence_block(self):
        with self.assertRaisesRegex(ValueError, "PREDECESSOR_NOT_CONFIGURED"):
            self.pair(configured=str(self.new))
        with self.assertRaisesRegex(ValueError, "CANDIDATE_NOT_CURRENT"):
            self.pair(current=Path(self.old))
        self.installer.add("b" * 40, 10, "0.3.3")
        with self.assertRaisesRegex(ValueError, "SEQUENCE_NOT_ADVANCING"):
            self.pair()


if __name__ == "__main__":
    unittest.main()
