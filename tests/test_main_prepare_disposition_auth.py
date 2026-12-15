"""Real OpenSSL Ed25519 fixture keys, disposable only; no production access."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"/"production"))
import main_prepare_disposition_auth as m
import main_prepare_reconciliation_controller as controller

PLAN={"schema":"kmj.historical-prepare-disposition-plan.v1",
      "disposition":"PROPOSE_ABANDONED_NOT_PREPARED","historicalCandidate":"a"*40,
      "historicalJournalSha256":"b"*64,"historicalArchiveSha256":"c"*64,
      "historicalWitnessSha256":"d"*64,"historicalPredecessor":"platform-"+"e"*12,
      "observedProduction":"platform-"+"f"*12,"observedStaging":"1"*40,
      "proposedFreshCandidate":"2"*40,"independentApproval":"REQUIRED",
      "freshRestoreRollback":"REQUIRED","releaseAdmission":"NOT_GRANTED"}

@unittest.skipUnless(sys.platform.startswith("linux"),"Linux OpenSSL memfd fixture")
class Auth(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root=Path(cls.temp.name)
        for n in ("owner","reviewer"):
            subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",
                            str(cls.root/(n+".pem"))],check=True,capture_output=True)
            subprocess.run(["openssl","pkey","-in",str(cls.root/(n+".pem")),
                            "-pubout","-outform","DER","-out",str(cls.root/(n+".der"))],
                            check=True,capture_output=True)
        owner=(cls.root/"owner.der").read_bytes()
        reviewer=(cls.root/"reviewer.der").read_bytes()
        cls.trust=m.Trust("3"*40,m.digest(owner),m.digest(reviewer),owner,reviewer)

    def setUp(self):
        self.auth={"schema":"kmj.historical-prepare-authorization.v1",
                   "action":"ABANDON_HISTORICAL_NOT_PREPARED",
                   "planSha256":m.digest(m.canonical(PLAN)),"nonce":"4"*64,
                   "issuedAt":1000,"expiresAt":1300,"reviewedControllerSha":self.trust.controller_sha,
                   "ownerKeySha256":self.trust.owner_spki_sha,
                   "reviewerKeySha256":self.trust.reviewer_spki_sha}

    def signed(self):
        raw=m.canonical(self.auth)
        data=self.root/"message"
        data.write_bytes(m.DOMAIN+raw)
        signatures=[]
        for n in ("owner","reviewer"):
            signatures.append(subprocess.run(["openssl","pkeyutl","-sign","-rawin",
                "-inkey",str(self.root/(n+".pem")),"-in",str(data)],
                check=True,capture_output=True).stdout)
        return raw,*signatures

    def verify(self,*,plan=PLAN,trust=None,now=1100,used=(),signatures=None):
        raw,o,r=signatures or self.signed()
        return m.verify_authorization(raw,o,r,plan,trust or self.trust,now=now,used_nonces=used)

    def test_valid_pair_not_admission(self):
        result=self.verify()
        self.assertEqual(result["releaseAdmission"],"NOT_GRANTED")
        self.assertEqual(result["reservation"],"NOT_PERFORMED")
        self.assertEqual(result["freshPrepare"],"REQUIRED")

    def test_replay(self):
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_REPLAY"):
            self.verify(used={"4"*64})

    def test_expired_and_future(self):
        for now in (999,1300):
            with self.assertRaisesRegex(m.Denied,"DISPOSITION_AUTH_EXPIRED"):
                self.verify(now=now)

    def test_plan_drift(self):
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_PLAN_DRIFT"):
            self.verify(plan={**PLAN,"observedProduction":"platform-"+"a"*12})

    def test_wrong_scope(self):
        self.auth["action"]="ACTIVATE_PRODUCTION"
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_AUTH_SCOPE"):
            self.verify()

    def test_same_key_not_independent(self):
        t=self.trust
        self.auth["reviewerKeySha256"]=t.owner_spki_sha
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_REVIEWER_NOT_INDEPENDENT"):
            self.verify(trust=m.Trust(t.controller_sha,t.owner_spki_sha,t.owner_spki_sha,
                         t.owner_der,t.owner_der))

    def test_signature_tamper(self):
        raw,o,r=self.signed()
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_SIGNATURE_INVALID"):
            self.verify(signatures=(raw,o,bytes([r[0]^1])+r[1:]))

    def test_signatures_cannot_swap_roles(self):
        raw,o,r=self.signed()
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_SIGNATURE_INVALID"):
            self.verify(signatures=(raw,r,o))

    def test_key_pin_mismatch(self):
        t=self.trust
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_KEY_PIN_MISMATCH"):
            self.verify(trust=m.Trust(t.controller_sha,t.owner_spki_sha,t.reviewer_spki_sha,
                         t.reviewer_der,t.owner_der))

    def test_duplicate_fields(self):
        raw,o,r=self.signed()
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_DUPLICATE_FIELD"):
            self.verify(signatures=(raw[:-1]+b',"nonce":"x"}',o,r))

    def test_controller_drift(self):
        self.auth["reviewedControllerSha"]="5"*40
        with self.assertRaisesRegex(m.Denied,"DISPOSITION_CONTROLLER_DRIFT"):
            self.verify()


    def reserve(self,dfd,signatures):
        return m._reserve(dfd,*signatures,PLAN,self.trust,now=1100,expected_uid=os.getuid())

    def test_durable_reservation_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                result=self.reserve(dfd,signed)
                self.assertEqual(result["reservation"],"DURABLE_RESERVED_NOT_DISPOSED")
                p=Path(tmp)/("4"*64+".reservation")
                raw=p.read_bytes()
                self.assertEqual(json.loads(raw)["releaseAdmission"],"NOT_GRANTED")
                self.assertEqual(p.stat().st_mode&0o777,0o600)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_REPLAY"):
                    self.reserve(dfd,signed)
                self.assertEqual(p.read_bytes(),raw)
            finally:
                os.close(dfd)

    def test_invalid_signature_creates_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                raw,o,r=self.signed()
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_SIGNATURE_INVALID"):
                    self.reserve(dfd,(raw,o,bytes([r[0]^1])+r[1:]))
                self.assertEqual(os.listdir(dfd),[])
            finally:
                os.close(dfd)

    def test_partial_reservation_fences_different_nonce(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/("9"*64+".reservation")
            p.touch(mode=0o600)
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_EXISTING_RESERVATION_REVIEW_REQUIRED"):
                    self.reserve(dfd,self.signed())
                self.assertEqual(p.read_bytes(),b"")
                self.assertEqual(len(os.listdir(dfd)),1)
            finally:
                os.close(dfd)


    def commit(self,dfd,signed,now=1100,plan=PLAN):
        return m._commit(dfd,*signed,plan,self.trust,now=now,expected_uid=os.getuid())

    def test_commit_preserves_reservation_and_denies_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(dfd,signed)
                reservation=Path(tmp)/("4"*64+".reservation")
                original=reservation.read_bytes()
                result=self.commit(dfd,signed)
                receipt=Path(tmp)/"disposition.json"
                raw=receipt.read_bytes()
                self.assertEqual(result["receiptSha256"],m.digest(raw))
                self.assertEqual(json.loads(raw)["disposition"],"ABANDONED_NOT_PREPARED")
                self.assertEqual(json.loads(raw)["releaseAdmission"],"NOT_GRANTED")
                self.assertEqual(reservation.read_bytes(),original)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_UNCERTAIN_OR_COMMITTED_LEDGER"):
                    self.commit(dfd,signed)
                self.assertEqual(receipt.read_bytes(),raw)
            finally:
                os.close(dfd)

    def test_missing_reservation_blocks_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_UNCERTAIN_OR_COMMITTED_LEDGER"):
                    self.commit(dfd,self.signed())
                self.assertEqual(os.listdir(dfd),[])
            finally:
                os.close(dfd)

    def test_tampered_reservation_blocks_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(dfd,signed)
                reservation=Path(tmp)/("4"*64+".reservation")
                reservation.write_bytes(b"tampered")
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_RESERVATION_MISMATCH"):
                    self.commit(dfd,signed)
                self.assertFalse((Path(tmp)/"disposition.json").exists())
            finally:
                os.close(dfd)

    def test_expired_authority_cannot_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(dfd,signed)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_AUTH_EXPIRED"):
                    self.commit(dfd,signed,now=1300)
                self.assertFalse((Path(tmp)/"disposition.json").exists())
            finally:
                os.close(dfd)

    def test_partial_commit_is_fenced(self):
        with tempfile.TemporaryDirectory() as tmp:
            dfd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(dfd,signed)
                receipt=Path(tmp)/"disposition.json"
                receipt.touch(mode=0o600)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_UNCERTAIN_OR_COMMITTED_LEDGER"):
                    self.commit(dfd,signed)
                self.assertEqual(receipt.read_bytes(),b"")
            finally:
                os.close(dfd)


    def test_committed_consumer_verifies_both_signatures_after_expiry(self):
        with tempfile.TemporaryDirectory() as tmp:
            fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(fd,signed)
                result=self.commit(fd,signed)
                digest=controller.verify_receipt(fd,PLAN,m,self.trust,
                                                now=2000,uid=os.getuid())
                self.assertEqual(digest,result["receiptSha256"])
            finally:
                os.close(fd)

    def test_consumer_rejects_uncommitted_reservation(self):
        with tempfile.TemporaryDirectory() as tmp:
            fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                self.reserve(fd,self.signed())
                with self.assertRaises(FileNotFoundError):
                    controller.verify_receipt(fd,PLAN,m,self.trust,now=1100,uid=os.getuid())
            finally:
                os.close(fd)

    def test_consumer_rejects_receipt_scope_tamper(self):
        with tempfile.TemporaryDirectory() as tmp:
            fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(fd,signed)
                self.commit(fd,signed)
                receipt=Path(tmp)/"disposition.json"
                data=json.loads(receipt.read_bytes())
                data["releaseAdmission"]="GRANTED"
                receipt.write_bytes(m.canonical(data)+b"\n")
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_COMMITTED_RECEIPT_MISMATCH"):
                    controller.verify_receipt(fd,PLAN,m,self.trust,now=1100,uid=os.getuid())
            finally:
                os.close(fd)

    def test_consumer_rejects_candidate_and_time_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(fd,signed)
                self.commit(fd,signed)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_PLAN_DRIFT"):
                    controller.verify_receipt(fd,{**PLAN,"proposedFreshCandidate":"9"*40},
                                              m,self.trust,now=1100,uid=os.getuid())
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_COMMITTED_TIME"):
                    controller.verify_receipt(fd,PLAN,m,self.trust,now=1099,uid=os.getuid())
            finally:
                os.close(fd)

    def test_consumer_rejects_unexpected_ledger_entry(self):
        with tempfile.TemporaryDirectory() as tmp:
            fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY)
            try:
                signed=self.signed()
                self.reserve(fd,signed)
                self.commit(fd,signed)
                (Path(tmp)/"unexpected").touch(mode=0o600)
                with self.assertRaisesRegex(m.Denied,"DISPOSITION_UNCERTAIN_OR_COMMITTED_LEDGER"):
                    controller.verify_receipt(fd,PLAN,m,self.trust,now=1100,uid=os.getuid())
            finally:
                os.close(fd)

if __name__=="__main__":
    unittest.main()
