import importlib.util
from pathlib import Path
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/production/owner_renew_v3_protocol_cap.py"
SPEC = importlib.util.spec_from_file_location("renewal", SCRIPT)
r = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(r)
NOW = r.stamp("2026-12-09T12:00:00Z")


def policies():
    owner = {
        "schema": 1, "enabled": True, "repo": "kmjtechno/kmj-codebridge",
        "profile": "owner-host-auto-sign-stable-only",
        "ownerConsent": "AUTO_SIGN_REVIEWED_MAIN_ONLY", "keyId": "kmj-release-2026",
        "repoPath": str(r.HOME / "source/kmj-codebridge"),
        "keyFile": str(r.HOME / ".config/kmj-codebridge/kmj-release-original.pem"),
        "publicKeyFile": str(r.HOME / ".config/kmj-codebridge/kmj-release-original.pub"),
        "approvedAt": "2026-11-23T00:00:00Z", "expiresAt": "2026-12-22T00:00:00Z",
        "maxSequence": 100,
    }
    pub = {
        "schema": 3, "mode": "reviewed-source-artifact-only",
        "repository": owner["repo"], "enabled": True,
        "approvedAt": r.stamp("2026-11-24T00:00:00Z"),
        "expiresAt": r.stamp(owner["expiresAt"]), "maxSequence": 100,
        "reviewers": ["nskmedia"],
    }
    return owner, pub


def journal():
    live = {"sequence": 100, "revision": "a"*40,
            "manifestSha256": "b"*64, "archiveSha256": "c"*64}
    state = {"schemaVersion": 1, "phase": "live", "release": live,
             "lastCutoverAt": 1, "errorCode": None, "cutoverFence": None,
             "policySha256": "d"*64}
    ledger = {"schemaVersion": 1, "channel": "v3", "baseline": live, "entries": []}
    return state, ledger


class Tests(unittest.TestCase):
    def test_only_caps_and_idempotent_partial_replay(self):
        owner, pub = policies()
        new_owner, new_pub = r.plan(owner, pub, NOW)
        self.assertEqual(new_owner, {**owner, "maxSequence": 99999})
        self.assertEqual(new_pub, {**pub, "maxSequence": 99999})
        self.assertEqual(r.plan(new_owner, pub, NOW), (new_owner, new_pub))
        self.assertEqual(r.plan(new_owner, new_pub, NOW), (new_owner, new_pub))
        with self.assertRaises(r.Blocked):
            r.plan(owner, new_pub, NOW)

    def test_reject_policy_changes(self):
        owner, pub = policies()
        for change in [{"enabled": False}, {"maxSequence": True},
                       {"maxSequence": 101}, {"repo": "wrong"},
                       {"expiresAt": "2027-01-01T00:00:00Z"}]:
            with self.assertRaises(r.Blocked):
                r.plan({**owner, **change}, pub, NOW)
        for change in [{"reviewers": ["a", "A"]}, {"maxSequence": 101},
                       {"expiresAt": NOW-1}, {"repository": "wrong"}]:
            with self.assertRaises(r.Blocked):
                r.plan(owner, {**pub, **change}, NOW)

    def test_pending_or_mismatched_release_blocks(self):
        state, ledger = journal()
        _, pub = policies()
        self.assertEqual(r.quiescent(state, ledger, pub), 100)
        for phase in ["idle", "prepared", "published", "feed_ready", "blocked"]:
            with self.assertRaises(r.Blocked):
                r.quiescent({**state, "phase": phase}, ledger, pub)
        with self.assertRaises(r.Blocked):
            r.quiescent(state, {**ledger, "entries": [{"state": "reserved"}]}, pub)
        with self.assertRaises(r.Blocked):
            r.quiescent({**state, "release": {**state["release"], "revision": "e"*40}},
                        ledger, pub)

    def test_duplicate_json_rejected(self):
        with self.assertRaises(r.Blocked):
            r.parse(b'{"maxSequence":100,"maxSequence":99999}')


if __name__ == "__main__":
    unittest.main()
