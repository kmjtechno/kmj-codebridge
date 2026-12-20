"""Offline unit tests for KMJ-elite V3 stale signed-candidate reconciliation."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "v3_reconcile",
    ROOT / "scripts" / "production" / "elite_v3_stale_candidate_reconciliation.py",
)
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)

STALE_SHA = "b43ff8b4739bce90fdeb9dbd48c9812c8123ac23"
MAIN_SHA = "0d0c1de75dc38b59b0c27f88cb605732f0621369"
LIVE_REV = "b5cfb5040788aff16a2ee6d971c296c8959a58b9"
NOW_MS = 1797677000000


def sample_policy(**overrides) -> dict:
    base = {
        "schema": 3,
        "repository": mod.ALLOWED_REPO,
        "expiresAt": NOW_MS + 86_400_000,
    }
    base.update(overrides)
    return base


def sample_request(**overrides) -> dict:
    base = {
        "repository": mod.ALLOWED_REPO,
        "confirm": mod.CONFIRM_FLAG,
        "staleSequence": 150,
        "successorSequence": 151,
        "staleSourceSha": STALE_SHA,
        "targetMainSha": MAIN_SHA,
        "preservedLiveRevision": LIVE_REV,
        "ownerApprovalDigest": "a" * 64,
        "reviewerApprovalDigest": "b" * 64,
    }
    base.update(overrides)
    return base


def sample_ledger(**overrides) -> dict:
    base = {
        "schema": 3,
        "phase": "prepared",
        "release": {
            "sequence": 149,
            "revision": LIVE_REV,
        },
        "prepared": {
            "sequence": 150,
            "sourceSha": STALE_SHA,
            "signatureDigest": "c" * 64,
            "artifactDigest": "d" * 64,
        },
        "history": [
            {"sequence": 149, "revision": LIVE_REV, "state": "published"},
        ],
        "dispositions": [],
    }
    base.update(overrides)
    return base


@unittest.skipUnless(sys.platform == "linux", "Linux ELITE V3 ledger transaction")
class StaleCandidateReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger_path = Path(self.tmp.name) / "artifact-v3-state.json"
        self.ledger_path.write_bytes(mod.encode_canonical(sample_ledger()))

    def test_reconciles_seq150_and_advances_monotonically_to_151_preserving_live(self):
        calls = []

        def fence(expected):
            calls.append(mod.digest(expected))

        result = mod.apply_fenced_reconciliation(
            self.ledger_path,
            sample_policy(),
            sample_request(),
            ack_present=False,
            now_ms=NOW_MS,
            fence_check=fence,
        )
        self.assertEqual(result["state"], "RECONCILED")
        self.assertEqual(result["disposedSequence"], 150)
        self.assertEqual(result["successorSequence"], 151)
        self.assertTrue(result["livePointerUnchanged"])
        self.assertFalse(result["sequenceReused"])
        self.assertGreaterEqual(len(calls), 3)

        updated = json.loads(self.ledger_path.read_text("utf-8"))
        self.assertEqual(updated["phase"], "live")
        self.assertIsNone(updated["prepared"])
        self.assertEqual(updated["nextSequence"], 151)
        self.assertEqual(updated["lastDisposedSequence"], 150)
        self.assertEqual(updated["release"], {"sequence": 149, "revision": LIVE_REV})
        self.assertEqual(len(updated["dispositions"]), 1)
        disp = updated["dispositions"][0]
        self.assertEqual(disp["disposition"], "superseded_unreleased")
        self.assertEqual(disp["sequence"], 150)
        self.assertEqual(disp["preservedSignatureDigest"], "c" * 64)
        self.assertEqual(disp["preservedArtifactDigest"], "d" * 64)

        stage_dir = self.ledger_path.parent / result["stageDir"]
        self.assertTrue((stage_dir / "ledger.original.json").is_file())
        self.assertTrue((stage_dir / "reconciliation-prepared.json").is_file())
        self.assertTrue((stage_dir / "reconciliation-committed.json").is_file())

    def test_idempotent_replay_returns_already_reconciled_without_reusing_sequence(self):
        first = mod.apply_fenced_reconciliation(
            self.ledger_path,
            sample_policy(),
            sample_request(),
            ack_present=False,
            now_ms=NOW_MS,
            fence_check=lambda _b: None,
        )
        self.assertEqual(first["state"], "RECONCILED")
        second = mod.apply_fenced_reconciliation(
            self.ledger_path,
            sample_policy(),
            sample_request(),
            ack_present=False,
            now_ms=NOW_MS + 1000,
            fence_check=lambda _b: None,
        )
        self.assertEqual(second["state"], "ALREADY_RECONCILED")
        self.assertEqual(second["ledgerSha256"], first["ledgerSha256"])

    def test_rejects_sequence_reuse_skip_ack_present_and_self_review(self):
        with self.assertRaisesRegex(mod.Blocked, "SEQUENCE_NOT_MONOTONIC"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(),
                sample_request(successorSequence=150),
                ack_present=False,
                now_ms=NOW_MS,
            )
        with self.assertRaisesRegex(mod.Blocked, "SEQUENCE_NOT_MONOTONIC"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(),
                sample_request(successorSequence=152),
                ack_present=False,
                now_ms=NOW_MS,
            )
        with self.assertRaisesRegex(mod.Blocked, "ALREADY_ACKNOWLEDGED"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(),
                sample_request(),
                ack_present=True,
                now_ms=NOW_MS,
            )
        with self.assertRaisesRegex(mod.Blocked, "INDEPENDENT_REVIEW_REQUIRED"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(),
                sample_request(ownerApprovalDigest="a" * 64, reviewerApprovalDigest="a" * 64),
                ack_present=False,
                now_ms=NOW_MS,
            )

    def test_rejects_expired_policy_wrong_schema_and_missing_confirmation(self):
        with self.assertRaisesRegex(mod.Blocked, "POLICY_EXPIRED"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(expiresAt=NOW_MS - 1),
                sample_request(),
                ack_present=False,
                now_ms=NOW_MS,
            )
        with self.assertRaisesRegex(mod.Blocked, "POLICY_SCHEMA_UNSUPPORTED"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(schema=2),
                sample_request(),
                ack_present=False,
                now_ms=NOW_MS,
            )
        with self.assertRaisesRegex(mod.Blocked, "OWNER_CONFIRM_REQUIRED"):
            mod.build_reconciled_ledger(
                self.ledger_path.read_bytes(),
                sample_policy(),
                sample_request(confirm="--force"),
                ack_present=False,
                now_ms=NOW_MS,
            )

    def test_post_replace_fence_failure_rolls_back_to_exact_original_bytes(self):
        original = self.ledger_path.read_bytes()
        count = 0

        def fail_on_post_check(_bytes):
            nonlocal count
            count += 1
            if count == 3:
                raise RuntimeError("shared signer fence lost after replace")

        result = mod.apply_fenced_reconciliation(
            self.ledger_path,
            sample_policy(),
            sample_request(),
            ack_present=False,
            now_ms=NOW_MS,
            fence_check=fail_on_post_check,
        )
        self.assertEqual(result["state"], "ROLLED_BACK")
        self.assertEqual(self.ledger_path.read_bytes(), original)
        stage_dir = self.ledger_path.parent / result["stageDir"]
        self.assertTrue((stage_dir / "reconciliation-rolled-back.json").is_file())

    def test_concurrent_signing_mutation_blocks_without_overwriting(self):
        def mutate_concurrently(_bytes):
            if self.ledger_path.read_bytes() == mod.encode_canonical(sample_ledger()):
                other = sample_ledger(phase="staged")
                self.ledger_path.write_bytes(mod.encode_canonical(other))

        with self.assertRaisesRegex(mod.Blocked, "CONCURRENT_MUTATION"):
            mod.apply_fenced_reconciliation(
                self.ledger_path,
                sample_policy(),
                sample_request(),
                ack_present=False,
                now_ms=NOW_MS,
                fence_check=mutate_concurrently,
            )
        self.assertEqual(json.loads(self.ledger_path.read_text("utf-8"))["phase"], "staged")


if __name__ == "__main__":
    unittest.main()
