"""Synthetic tests for the exact historical disposition proposal, no host access."""
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"/"production"))
import plan_main_prepare_reconciliation_20261215 as m

ARCHIVE="a"*64
JOURNAL=("\n".join(["CANDIDATE="+m.OLD,"LIVE="+m.PREDECESSOR,
         "STAGE=bfb920ec"+"a"*32,"build:STARTED","build:PASS","backup:STARTED"])+"\n").encode()
WITNESS=json.dumps({"approvedSha":m.OLD,"currentRelease":m.PREDECESSOR,
                    "backupSha256":ARCHIVE}).encode()

def bind(j=JOURNAL,w=WITNESS,a=ARCHIVE,b=m.BASELINE):
    return m.bind_plan(j,w,a,b,journal_hash=hashlib.sha256(JOURNAL).hexdigest(),
                       expected_archive=ARCHIVE)

class Reconciliation(unittest.TestCase):
    def test_plan_is_not_approval(self):
        p=bind()
        self.assertEqual(p["disposition"],"PROPOSE_ABANDONED_NOT_PREPARED")
        self.assertEqual(p["releaseAdmission"],"NOT_GRANTED")
        self.assertEqual(p["freshRestoreRollback"],"REQUIRED")
        self.assertEqual(p["independentApproval"],"REQUIRED")
        self.assertEqual(p["proposedFreshCandidate"],m.NEXT)

    def test_journal_tamper(self):
        with self.assertRaisesRegex(m.Blocked,"JOURNAL_DIGEST_MISMATCH"):
            bind(j=JOURNAL+b"backup:PASS\n")

    def test_fabricated_phase_even_with_matching_digest(self):
        j=JOURNAL.replace(b"backup:STARTED",b"backup:PASS")
        with self.assertRaisesRegex(m.Blocked,"HISTORICAL_PHASE_DRIFT"):
            m.bind_plan(j,WITNESS,ARCHIVE,m.BASELINE,journal_hash=hashlib.sha256(j).hexdigest(),
                        expected_archive=ARCHIVE)

    def test_wrong_archive(self):
        with self.assertRaisesRegex(m.Blocked,"ARCHIVE_DIGEST_MISMATCH"):
            bind(a="b"*64)

    def test_wrong_predecessor(self):
        with self.assertRaisesRegex(m.Blocked,"WITNESS_DRIFT"):
            bind(w=WITNESS.replace(m.PREDECESSOR.encode(),b"platform-123456789abc"))

    def test_duplicate_json_field(self):
        with self.assertRaisesRegex(m.Blocked,"DUPLICATE_FIELD"):
            bind(w=WITNESS[:-1]+b',"approvedSha":"x"}')

    def test_moved_baseline(self):
        with self.assertRaisesRegex(m.Blocked,"BASELINE_DRIFT"):
            bind(b=("platform-"+m.OLD[:12],m.BASELINE[1]))

    def test_unknown_partial_journal_fences(self):
        name="universal-prepare-"+"a"*40+".journal"
        with patch.object(m.os,"listdir",return_value=[name]),patch.object(m,"read",return_value=b"PREPARED_NOT_ADMITTED\n"):
            with self.assertRaisesRegex(m.Blocked,"OTHER_UNFINISHED_PREPARE"):
                m.inventory(3)

if __name__=="__main__":
    unittest.main()
