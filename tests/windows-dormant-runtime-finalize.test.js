import test from "node:test";
import assert from "node:assert/strict";
import {
  admitDormantRuntimeIdentity,
  finalizeWindowsDormantRuntime,
} from "../src/windows-dormant-runtime-finalize.js";

const sha = "a".repeat(64);
const revision = "b".repeat(40);

function fixture() {
  const identity = {
    sequence: 61,
    revision,
    nativePairManifestSha256: "c".repeat(64),
    archiveSha256: "d".repeat(64),
    archiveBytes: 1024,
    manifestSha256: "e".repeat(64),
    nativePairCandidateName: "candidate-" + revision + "-ABC123",
    nativeRuntimeCandidateName: "candidate-" + revision + "-DEF456",
  };
  const input = {
    scope: { device: "fixture-device", project: "fixture-project" },
  };
  const snapshot = {
    sha256: sha,
    records: 1,
    row: {
      ...input.scope,
      state: "READY",
      highestAcceptedSequence: 61,
      active: {
        sequence: 61,
        revision,
        nativePairManifestSha256: identity.nativePairManifestSha256,
      },
      nativeBootstrap: identity,
    },
  };
  return {
    snapshot,
    input,
    evidence: {
      plan: { ...identity },
      pairDigest: identity.nativePairManifestSha256,
    },
  };
}

test("dormant finalization admits only the exact signed genesis identity", () => {
  const { snapshot, input, evidence } = fixture();
  assert.equal(
    admitDormantRuntimeIdentity(snapshot, sha, input, evidence),
    snapshot.row.nativeBootstrap,
  );
});

test("dormant finalization refuses stale, updated, mismatched or pending identities", () => {
  for (const mutate of [
    (f) => {
      f.snapshot.sha256 = "f".repeat(64);
    },
    (f) => {
      f.snapshot.records = 3;
    },
    (f) => {
      f.snapshot.row.state = "PENDING";
    },
    (f) => {
      f.snapshot.row.state = "ROLLED_BACK";
    },
    (f) => {
      delete f.snapshot.row.nativeBootstrap;
    },
    (f) => {
      f.snapshot.row.highestAcceptedSequence++;
    },
    (f) => {
      f.snapshot.row.active.sequence++;
    },
    (f) => {
      f.snapshot.row.active.revision = "f".repeat(40);
    },
    (f) => {
      f.input.scope.project = "other";
    },
    (f) => {
      f.evidence.plan.manifestSha256 = "f".repeat(64);
    },
    (f) => {
      f.evidence.plan.archiveBytes++;
    },
    (f) => {
      f.evidence.pairDigest = "f".repeat(64);
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(
      () => admitDormantRuntimeIdentity(f.snapshot, sha, f.input, f.evidence),
      /WINDOWS_DORMANT_RUNTIME_FINALIZATION_UNVERIFIED/,
    );
  }
});

test("non-Windows invocation cannot mutate a stage", async (t) => {
  if (process.platform === "win32")
    return t.skip("Windows uses its real protected workspace");
  await assert.rejects(
    finalizeWindowsDormantRuntime("not-a-workspace", {}, sha),
    /WINDOWS_DORMANT_RUNTIME_FINALIZATION_UNVERIFIED/,
  );
});
