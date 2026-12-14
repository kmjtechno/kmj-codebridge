import concurrent.futures
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "scripts/production/elite_main_platform_prepare_fence.py"
SPEC = importlib.util.spec_from_file_location("prepare_fence", SOURCE)
FENCE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FENCE)


@unittest.skipUnless(os.name == "posix" and hasattr(os, "O_NOFOLLOW"), "POSIX fence primitives")
class PrepareFenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.fd = os.open(self.tmp.name, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)
        self.uid = os.geteuid()
        self.record = {"project": "kmj-main-platform", "action": "fixed-staging-deploy",
                       "candidateSha": "a" * 40, "expectedStagingSha": "b" * 40,
                       "expectedLiveRelease": "platform-" + "c" * 12}

    def test_exact_durable_reservation(self):
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        self.assertTrue(FENCE._matches(self.fd, self.record, self.uid))
        self.assertFalse(FENCE._reserve(self.fd, self.record, self.uid))
        other = dict(self.record, expectedLiveRelease="platform-" + "d" * 12)
        self.assertFalse(FENCE._matches(self.fd, other, self.uid))
        self.assertFalse(FENCE._reserve(self.fd, other, self.uid))

    def test_concurrent_reservation_has_one_winner(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(lambda _: FENCE._reserve(self.fd, self.record, self.uid), range(16)))
        self.assertEqual(outcomes.count(True), 1)
        self.assertTrue(FENCE._matches(self.fd, self.record, self.uid))

    def test_fsync_failure_keeps_fence(self):
        with patch.object(FENCE.os, "fsync", side_effect=OSError("fixture")):
            with self.assertRaises(OSError):
                FENCE._reserve(self.fd, self.record, self.uid)
        self.assertFalse(FENCE._reserve(self.fd, self.record, self.uid))

    def test_symlink_never_followed(self):
        target = Path(self.tmp.name) / "target"
        target.write_text("unchanged")
        (Path(self.tmp.name) / FENCE.NAME).symlink_to(target)
        self.assertFalse(FENCE._reserve(self.fd, self.record, self.uid))
        self.assertFalse(FENCE._matches(self.fd, self.record, self.uid))
        self.assertEqual(target.read_text(), "unchanged")

    def test_corrupt_record_never_replaced(self):
        path = Path(self.tmp.name) / FENCE.NAME
        path.write_text("partial")
        path.chmod(0o600)
        self.assertFalse(FENCE._matches(self.fd, self.record, self.uid))
        self.assertFalse(FENCE._reserve(self.fd, self.record, self.uid))
        self.assertEqual(path.read_text(), "partial")

    def test_extra_field_rejected(self):
        with self.assertRaises(ValueError):
            FENCE._reserve(self.fd, dict(self.record, command="arbitrary"), self.uid)
        self.assertFalse((Path(self.tmp.name) / FENCE.NAME).exists())

    def test_writable_directory_rejected(self):
        os.chmod(self.tmp.name, 0o770)
        try:
            with self.assertRaises(ValueError):
                FENCE._reserve(self.fd, self.record, self.uid)
        finally:
            os.chmod(self.tmp.name, 0o700)


    def test_consume_requires_matching_pending(self):
        self.assertFalse(FENCE._consume(self.fd, self.record, self.uid))
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        other = dict(self.record, expectedLiveRelease="platform-" + "d" * 12)
        self.assertFalse(FENCE._consume(self.fd, other, self.uid))
        self.assertTrue(FENCE._consume(self.fd, self.record, self.uid))
        self.assertFalse(FENCE._consume(self.fd, self.record, self.uid))
        self.assertTrue(FENCE._matches(self.fd, self.record, self.uid))

    def test_concurrent_consumption_single_winner(self):
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(lambda _: FENCE._consume(self.fd, self.record, self.uid), range(16)))
        self.assertEqual(outcomes.count(True), 1)

    def test_uncertain_consumption_remains_sticky(self):
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        with patch.object(FENCE.os, "fsync", side_effect=OSError("fixture")):
            with self.assertRaises(OSError):
                FENCE._consume(self.fd, self.record, self.uid)
        self.assertFalse(FENCE._consume(self.fd, self.record, self.uid))

    def test_consumed_marker_blocks_missing_pending_replay(self):
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        self.assertTrue(FENCE._consume(self.fd, self.record, self.uid))
        (Path(self.tmp.name) / FENCE.NAME).unlink()
        self.assertFalse(FENCE._reserve(self.fd, self.record, self.uid))
        self.assertFalse(FENCE._consume(self.fd, self.record, self.uid))

    def test_consumed_symlink_never_followed(self):
        self.assertTrue(FENCE._reserve(self.fd, self.record, self.uid))
        target = Path(self.tmp.name) / "target"
        target.write_text("unchanged")
        (Path(self.tmp.name) / FENCE.CONSUMED).symlink_to(target)
        self.assertFalse(FENCE._consume(self.fd, self.record, self.uid))
        self.assertEqual(target.read_text(), "unchanged")


if __name__ == "__main__":
    unittest.main()
