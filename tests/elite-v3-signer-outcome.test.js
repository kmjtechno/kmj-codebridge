import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test(
  "V3 signer outcomes remain fail-closed and report exact CI deferral",
  { skip: process.platform === "win32" },
  () => {
    const production = fileURLToPath(
      new URL("../scripts/production/", import.meta.url),
    );
    const code = String.raw`
import hashlib
import json
from pathlib import Path
import runpy
import sys
import types
import unittest
from unittest.mock import Mock, patch

root = Path(sys.argv[1])
previous = runpy.run_path(str(root / "elite_universal_exact_request_candidate.py"))
builder = runpy.run_path(str(root / "elite_v3_diagnostic_successor_candidate.py"))
base = (root / "owner_elite_artifact_release_v3.py").read_bytes()
signer = (root / "elite-auto-sign-artifact-v3.mjs").read_bytes()
_, predecessor = previous["build_exact_request_successor"](
    signer, previous["build_installed_observer_fixture"](base))
candidate = builder["build_candidate"](predecessor)
m = types.ModuleType("controller")
exec(compile(candidate, "<diagnostic-candidate>", "exec"), m.__dict__)
identity = {"sequence": 157, "revision": "a" * 40,
            "manifestSha256": "b" * 64, "archiveSha256": "c" * 64}

def result(state, rc=0, **fields):
    payload = {"state": state, "publicationAttempted": False,
               "deploymentAttempted": False, **fields}
    return types.SimpleNamespace(returncode=rc, stdout=json.dumps(payload).encode())

def adapter_for(child):
    adapter = object.__new__(m.HostAdapter)
    adapter.r = types.SimpleNamespace(NODE="/fixed/test/node",
                                      verified_live_release=Mock())
    adapter.requested_revision = None
    adapter.bundle = Mock(return_value=(identity, {}, {}))
    return adapter

class OutcomeTests(unittest.TestCase):
    def test_exact_predecessors_retained(self):
        self.assertEqual(hashlib.sha256(base).hexdigest(), previous["REPOSITORY_CONTROLLER"])
        self.assertEqual(hashlib.sha256(predecessor).hexdigest(), builder["PREDECESSOR_SHA256"])
        self.assertEqual(hashlib.sha256(candidate).hexdigest(), builder["SUCCESSOR_SHA256"])
        self.assertEqual(candidate, builder["build_candidate"](predecessor))
        with self.assertRaisesRegex(ValueError, "PREDECESSOR_MISMATCH"):
            builder["build_candidate"](predecessor + b"\n")
        with patch.dict(builder["build_candidate"].__globals__, SUCCESSOR_SHA256="0" * 64):
            with self.assertRaisesRegex(ValueError, "SUCCESSOR_MISMATCH"):
                builder["build_candidate"](predecessor)

    def test_requested_revision_fence_still_checks_bundle(self):
        adapter = adapter_for(None)
        adapter.requested_revision = "d" * 40
        child = result("ALREADY_CURRENT", revision=identity["revision"], sequence=157)
        with patch.object(m, "verified_sources"), patch.object(m.subprocess, "run", return_value=child) as run:
            with self.assertRaisesRegex(m.Blocked, "REQUEST_BUNDLE_MISMATCH"):
                adapter.next_release()
        self.assertEqual(run.call_args.args[0][-1], adapter.requested_revision)

    def test_deferred_never_reads_retained_bundle(self):
        adapter = adapter_for(None)
        child = result("DEFERRED", reason="V3_EXACT_MAIN_CI_REQUIRED")
        with patch.object(m, "verified_sources"), patch.object(m.subprocess, "run", return_value=child):
            with self.assertRaises(m.SignerDeferred):
                adapter.next_release()
        adapter.bundle.assert_not_called()

    def test_cycle_keeps_live_state_without_mutation_on_deferral(self):
        state = dict(m.initial_state(), phase="live", release=identity,
                     policySha256="d" * 64, lastCutoverAt=1)
        adapter = Mock()
        adapter.is_live.return_value = True
        adapter.next_release.side_effect = m.SignerDeferred()
        persist = Mock()
        outcome, observed = m.cycle(adapter, state, 2000, persist)
        self.assertEqual(outcome, "DEFERRED_EXACT_MAIN_CI_REQUIRED")
        self.assertEqual(observed, state)
        persist.assert_not_called()
        adapter.publish.assert_not_called()
        adapter.cutover.assert_not_called()
        adapter.feed.assert_not_called()

    def test_cooldown_still_precedes_signer(self):
        state = dict(m.initial_state(), phase="live", release=identity,
                     policySha256="d" * 64, lastCutoverAt=100)
        adapter = Mock()
        adapter.is_live.return_value = True
        persist = Mock()
        self.assertEqual(m.cycle(adapter, state, 200, persist)[0], "COOLDOWN")
        adapter.next_release.assert_not_called()
        persist.assert_not_called()

    def test_valid_staged_and_already_current_keep_verified_bundle_path(self):
        for state in ("PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", "ALREADY_CURRENT"):
            with self.subTest(state=state):
                adapter = adapter_for(None)
                child = result(state, revision=identity["revision"], sequence=157)
                with patch.object(m, "verified_sources"), patch.object(m.subprocess, "run", return_value=child):
                    self.assertEqual(adapter.next_release(), identity)
                adapter.bundle.assert_called_once_with()

    def test_invalid_child_receipts_fail_closed(self):
        invalid = [
            types.SimpleNamespace(returncode=0, stdout=b"{malformed"),
            types.SimpleNamespace(returncode=0, stdout=b"x" * 4097),
            result("DEFERRED", reason="UNKNOWN"),
            result("DEFERRED", reason="V3_EXACT_MAIN_CI_REQUIRED", publicationAttempted=True),
            result("DEFERRED", reason="V3_EXACT_MAIN_CI_REQUIRED", deploymentAttempted=True),
            result("PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", revision=identity["revision"], sequence=True),
            result("ALREADY_CURRENT", revision="bad", sequence=157),
            result("ALREADY_CURRENT", rc=3, revision=identity["revision"], sequence=157),
            result("BLOCKED", rc=2, reason="V3_OWNER_POLICY_INVALID"),
        ]
        for child in invalid:
            with self.subTest(child=child):
                adapter = adapter_for(None)
                with patch.object(m, "verified_sources"), patch.object(m.subprocess,"run",return_value=child):
                    with self.assertRaises(m.Blocked):
                        adapter.next_release()
                adapter.bundle.assert_not_called()

unittest.main(argv=["fixture"], exit=True)
`;
    const result = spawnSync("python3", ["-I", "-B", "-c", code, production], {
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
  },
);
