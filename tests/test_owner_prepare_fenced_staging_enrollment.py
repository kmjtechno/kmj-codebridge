"""Disposable filesystem tests only; never invoke the root enrollment entry."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "scripts/production/owner_prepare_fenced_staging_enrollment.py"
SPEC = importlib.util.spec_from_file_location("enrollment_fixture", SOURCE)
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


@unittest.skipUnless(os.name == "posix" and hasattr(os, "O_NOFOLLOW"), "POSIX file contract")
class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)
        self.uid = os.geteuid()
        self.revision = "a" * 40
        self.stage = "b" * 40
        self.prod = "platform-" + "c" * 12
        self.files = {name: name.encode("ascii") for name in
                      set(M.PINS) | {"old-runner.sh", "old-staging.service", "old-approval.json"}}
        self.metadata = {name: {"uid": 0, "gid": 0, "mode": 0o600}
                         for name in self.files if name.startswith("old-")}
        self.receipt = M.manifest(self.files, self.revision, self.stage,
                                  self.prod, self.metadata)

    def create(self, recheck=lambda: True):
        M.create_bundle(self.fd, self.revision, self.files, self.receipt, self.uid, recheck)

    def test_create_bundle_exact_and_private(self):
        self.create()
        folder = self.root / self.revision
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        for name, raw in self.files.items():
            self.assertEqual((folder / name).read_bytes(), raw)
            self.assertEqual((folder / name).stat().st_mode & 0o777, 0o600)
        doc = json.loads((folder / "bundle.json").read_bytes())
        self.assertEqual(doc["incumbentMetadata"], self.metadata)
        self.assertEqual(doc["files"], {k: hashlib.sha256(v).hexdigest() for k, v in self.files.items()})
        for key in ("installation", "approvalMutation", "activation"):
            self.assertIs(doc[key], False)

    def test_duplicate_refuses_without_replacing(self):
        self.create()
        before = (self.root / self.revision / "bundle.json").read_bytes()
        with self.assertRaises(FileExistsError):
            self.create()
        self.assertEqual((self.root / self.revision / "bundle.json").read_bytes(), before)

    def test_drift_retains_partial_without_receipt(self):
        with self.assertRaisesRegex(ValueError, "ENROLLMENT_HOST_DRIFT"):
            self.create(lambda: False)
        self.assertFalse((self.root / self.revision / "bundle.json").exists())
        self.assertTrue((self.root / self.revision / "runner.sh").exists())
        with self.assertRaises(FileExistsError):
            self.create()

    def test_fsync_failure_retains_uncertain_state(self):
        with patch.object(M.os, "fsync", side_effect=OSError("fixture")):
            with self.assertRaises(OSError):
                self.create()
        self.assertTrue((self.root / self.revision).is_dir())
        self.assertFalse((self.root / self.revision / "bundle.json").exists())
        with self.assertRaises(FileExistsError):
            self.create()

    def test_existing_symlink_never_followed(self):
        target = self.root / "target"
        target.mkdir()
        (self.root / self.revision).symlink_to(target)
        with self.assertRaises(FileExistsError):
            self.create()
        self.assertEqual(list(target.iterdir()), [])

    def test_symlink_source_rejected(self):
        original = self.root / "original"
        original.write_bytes(b"original")
        (self.root / "alias").symlink_to(original)
        with self.assertRaises(OSError):
            M.read_at(self.fd, "alias", self.uid, 128)

    def test_wrong_receipt_rejected_before_writes(self):
        doc = json.loads(self.receipt)
        doc["activation"] = True
        self.receipt = M.render(doc)
        with self.assertRaisesRegex(ValueError, "ENROLLMENT_RECEIPT_MISMATCH"):
            self.create()
        self.assertFalse((self.root / self.revision).exists())

    def test_metadata_must_be_root_owned_and_protected(self):
        for change in ({"uid": 1000}, {"mode": 0o666}, {"mode": True}):
            with self.subTest(change=change):
                metadata = {k: dict(v) for k, v in self.metadata.items()}
                metadata["old-runner.sh"].update(change)
                with self.assertRaisesRegex(ValueError, "ENROLLMENT_INCUMBENT_METADATA"):
                    M.manifest(self.files, self.revision, self.stage, self.prod, metadata)

    def test_duplicate_and_nonfinite_json_rejected(self):
        for raw in (b'{"x":1,"x":2}', b'{"x":NaN}'):
            with self.assertRaises(ValueError):
                M.strict_json(raw)

    def test_all_candidate_source_pins_match_repository(self):
        for name, (filename, pin) in M.PINS.items():
            with self.subTest(name=name):
                raw = (SOURCE.parent / filename).read_bytes()
                self.assertEqual(M.blob(raw), pin)
        self.assertEqual(M.blob((SOURCE.parents[2] / M.ALIGN).read_bytes()), M.ALIGN_BLOB)


if __name__ == "__main__":
    unittest.main()
