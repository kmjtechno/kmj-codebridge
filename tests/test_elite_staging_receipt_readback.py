"""Exercise the exact pinned reader with temporary, unprivileged fixtures."""
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import Mock

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts" / "production"
sys.path.insert(0, str(SCRIPTS))
import elite_staging_receipt_readback as reader

STAGE = "a" * 40
OLD = "b" * 40
LIVE = "platform-" + OLD[:12]
PRIOR = "platform-" + "c" * 12
NOW = 1797771477
HEADER = "HTTP/2 200\r\nX-KMJ-Deploy-SHA: {}\r\n\r\n"


def no_https():
    raise OSError("AF_UNIX only")


class Readback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        helper = Path(cls.temp.name)
        payload = runpy.run_path(str(SCRIPTS / "owner_install_receipt_readback.py"))
        for name, content in payload["decoded"]().items():
            (helper / name).write_bytes(content)
        reader.check_package(helper, os.getuid())
        sys.path.insert(0, str(helper))
        import elite_release_receipt_readback
        cls.core = elite_release_receipt_readback
        cls.addClassCleanup(sys.path.remove, str(helper))

    def test_closure_rejects_unexpected_files(self):
        helper = Path(self.temp.name)
        extra = helper / "extra"
        extra.touch()
        self.addCleanup(extra.unlink)
        with self.assertRaises(ValueError):
            reader.check_package(helper, os.getuid())

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.link = self.directory / "stage"
        self.link.symlink_to("../releases/" + STAGE + "/apps/platform")
        self.manifest = self.directory / "staging.json"
        self.manifest.write_text(json.dumps(dict(
            schema="kmj.main-platform.staging-approval.v1", approvedSha=STAGE,
            expectedCurrentSha=OLD, expectedProductionRelease=LIVE,
            runnerSha256="1"*64, unitSha256="2"*64, backupVerified=True,
            rollbackVerified=True, storageVerified=True, zeroAdditionalCostVerified=True)))
        self.manifest.chmod(0o644)
        self.approval = dict(approvedSha=OLD, expectedCurrentRelease=PRIOR,
                             backupVerified=True, rollbackVerified=True)
        for kind in ("staging-origin", "public-qa"):
            self.write(kind)

    def write(self, kind, sha=STAGE, prev=LIVE, age=1881):
        return self.core.staging.write_receipt(dict(
            schema=self.core.ra.RECEIPT_SCHEMA, kind=kind, host="kmj-elite",
            approvedSha=sha, expectedCurrentRelease=prev, capturedAt=NOW-age,
            result="pass", artifactSha256="d"*64), self.directory, os.getuid())

    def read(self, fetch=no_https, live=lambda: LIVE):
        return reader.observe(self.core, lambda: self.approval, lambda _: None, live,
                              self.manifest, self.link, self.directory, fetch, os.getuid(), lambda: NOW)

    def test_pointer_visible_without_target_or_network_and_scopes_never_mix(self):
        result = self.read()
        self.assertEqual(result["stagingSha"], STAGE)
        self.assertIsNone(result["stagingHttpsSha"])
        self.assertEqual(result["approvedSha"], OLD)
        self.assertEqual(result["approvalStatus"], "APPROVED_RELEASE_ALREADY_LIVE")
        self.assertFalse(result["activationAuthorized"])
        self.assertNotIn("artifactSha256", json.dumps(result))
        for kind in self.core.KINDS:
            self.assertEqual(result["approvalReceipts"][kind]["status"], "MISSING_OR_UNTRUSTED")
            if kind in ("staging-origin", "public-qa"):
                self.assertEqual(result["stagingReceipts"][kind], dict(status="FRESH_PASS", ageSeconds=1881))
            else:
                self.assertEqual(result["stagingReceipts"][kind]["status"], "MISSING_OR_UNTRUSTED")
        self.approval = None
        self.assertEqual(self.read()["approvalReceipts"], {})
        self.assertEqual(self.read()["stagingReceipts"], result["stagingReceipts"])

    def test_https_disagreement_blocks_candidate_without_overwriting_pointer(self):
        match = self.read(lambda: ("200", HEADER.format(STAGE)))
        self.assertEqual(match["stagingHttpsSha"], STAGE)
        self.assertEqual(match["stagingReceipts"]["public-qa"]["status"], "FRESH_PASS")
        conflict = self.read(lambda: ("200", HEADER.format(OLD)))
        self.assertEqual(conflict["stagingSha"], STAGE)
        self.assertEqual(conflict["stagingHttpsSha"], OLD)
        self.assertEqual(conflict["stagingReceipts"], {})

    def test_no_credit_for_wrong_identity_stale_or_untrusted_files(self):
        kind = "public-qa"
        self.write(kind, OLD, PRIOR)
        self.write(kind, STAGE[:12] + "d"*28)
        result = self.read()
        self.assertEqual(result["approvalReceipts"][kind]["status"], "FRESH_PASS")
        self.assertEqual(result["stagingReceipts"][kind]["status"], "RECEIPT_IDENTITY")
        for change, status in [({"prev": PRIOR}, "RECEIPT_IDENTITY"),
                               ({"age": 14401}, "RECEIPT_STALE"),
                               ({"age": -61}, "RECEIPT_STALE")]:
            self.write(kind, **change)
            self.assertEqual(self.read()["stagingReceipts"][kind]["status"], status)
        path = self.write(kind)
        path.chmod(0o644)
        self.assertEqual(self.read()["stagingReceipts"][kind]["status"], "MISSING_OR_UNTRUSTED")
        path.unlink()
        path.symlink_to(self.manifest)
        self.assertEqual(self.read()["stagingReceipts"][kind]["status"], "MISSING_OR_UNTRUSTED")

    def test_approval_and_pointer_must_match(self):
        self.assertEqual(self.read(live=lambda: PRIOR)["stagingReceipts"], {})
        original = self.manifest.read_text()
        for invalid in [original.replace(STAGE, "e"*40), original.replace("true", "1"),
                        '{"approvedSha":"' + STAGE + '",' + original[1:]]:
            self.manifest.write_text(invalid)
            self.assertEqual(self.read()["stagingReceipts"], {})
        self.manifest.write_text(original)
        self.manifest.chmod(0o666)
        self.assertEqual(self.read()["stagingReceipts"], {})
        self.manifest.chmod(0o600)
        self.link.unlink()
        self.link.symlink_to("../releases/foo/../" + STAGE + "/apps/platform")
        result = self.read(lambda: ("200", HEADER.format(STAGE)))
        self.assertIsNone(result["stagingSha"])
        self.assertEqual(result["stagingReceipts"], {})

    def test_changes_during_read_fail_closed(self):
        with self.assertRaises(ValueError):
            self.read(live=Mock(side_effect=[LIVE, PRIOR]))

        def change_pointer():
            self.link.unlink()
            self.link.symlink_to("../releases/" + OLD + "/apps/platform")
            return "200", HEADER.format(STAGE)
        with self.assertRaises(ValueError):
            self.read(change_pointer)


if __name__ == "__main__":
    unittest.main()
