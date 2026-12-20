"""Real disposable Git checkout test, no production paths or services."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "scripts/production"
spec = importlib.util.spec_from_file_location(
    "retirement", ROOT / "elite_lossless_worktree_retirement.py")
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


@unittest.skipUnless(sys.platform == "linux" and os.geteuid() != 0,
                     "Nonroot Linux Git transaction")
class RetirementTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.repo, self.active, self.archive = (root / n for n in ("repo", "active", "archive"))
        for folder in (self.repo, self.active, self.archive):
            folder.mkdir(mode=0o700)
        self.cmd("init", "-q")
        self.cmd("config", "user.name", "Test")
        self.cmd("config", "user.email", "test@example.invalid")
        (self.repo / ".gitignore").write_text("private/\n")
        (self.repo / "tracked").write_text("original")
        self.cmd("add", ".")
        self.cmd("commit", "-qm", "fixture")
        self.head = self.cmd("rev-parse", "HEAD").strip()
        self.src = self.active / "lane1"
        self.cmd("worktree", "add", "--detach", str(self.src), self.head)
        (self.src / "private").mkdir()
        (self.src / "private" / "owner").write_bytes(b"KEEP IGNORED")
        (self.src / "tracked").write_bytes(b"KEEP MODIFIED")
        (self.src / "untracked").write_bytes(b"KEEP UNTRACKED")

    def cmd(self, *argv):
        return subprocess.check_output(["git", "-C", str(self.repo), *argv],
                                       stderr=subprocess.DEVNULL, text=True)

    def retire(self, guard=lambda: None, head=None):
        return r.retire(self.repo, self.active, self.archive, "lane1",
                        head or self.head, guard, minimum_free=0)

    def test_preserves_entire_inode_and_contents(self):
        ino = self.src.stat().st_ino
        result = self.retire()
        self.assertTrue(result["activeSlotReleased"])
        dest = self.archive / ("lane1-" + self.head)
        self.assertEqual(dest.stat().st_ino, ino)
        self.assertEqual((dest / "private/owner").read_bytes(), b"KEEP IGNORED")
        self.assertEqual((dest / "tracked").read_bytes(), b"KEEP MODIFIED")
        self.assertEqual((dest / "untracked").read_bytes(), b"KEEP UNTRACKED")
        self.assertEqual((self.repo / "tracked").read_bytes(), b"original")
        self.assertFalse(self.src.exists())
        self.assertIn("locked", self.cmd("worktree", "list", "--porcelain"))

    def test_wrong_head_or_lost_guard_preserves_source(self):
        with self.assertRaisesRegex(ValueError, "REGISTRY_IDENTITY_CHANGED"):
            self.retire(head="0" * 40)

        def denied():
            raise ValueError("maintenance lost")

        with self.assertRaisesRegex(ValueError, "maintenance lost"):
            self.retire(denied)
        self.assertTrue(self.src.exists())
        self.assertEqual(list(self.archive.iterdir()), [])

    def test_existing_archive_never_overwritten(self):
        dest = self.archive / ("lane1-" + self.head)
        dest.mkdir()
        (dest / "keep").write_bytes(b"owner archive")
        with self.assertRaisesRegex(ValueError, "DESTINATION_EXISTS"):
            self.retire()
        self.assertTrue(self.src.exists())
        self.assertEqual((dest / "keep").read_bytes(), b"owner archive")


if __name__ == "__main__":
    unittest.main()
