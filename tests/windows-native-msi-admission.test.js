import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectWindowsNativeFirstActivation,
  verifyNativeFirstActivationIdentity,
} from "../src/windows-native-msi-admission.js";

const sha = "f".repeat(64);
const original = {
  device: "p520-codebridge",
  project: "kmj-codebridge",
  plan: { sequence: 61, revision: "a".repeat(40) },
  pairDigest: "b".repeat(64),
};
const sid = "S-1-5-21-2734629729-2540821879-3715402744-1001";
function snapshot() {
  return {
    sha256: sha,
    records: 1,
    row: {
      device: original.device,
      project: original.project,
      state: "READY",
      highestAcceptedSequence: 61,
      active: {
        sequence: 61,
        revision: original.plan.revision,
        nativePairManifestSha256: original.pairDigest,
      },
      nativeBootstrap: {
        sequence: 61,
        revision: original.plan.revision,
        nativePairManifestSha256: original.pairDigest,
      },
    },
  };
}

test("activation bootstrap identity is exact signed dormant genesis", () => {
  const actual = verifyNativeFirstActivationIdentity(snapshot(), original, sid);
  assert.deepEqual(actual, {
    sequence: 61,
    revision: original.plan.revision,
    nativePairManifestSha256: original.pairDigest,
    journalSha256: sha,
    device: original.device,
    project: original.project,
    ownerSid: sid,
  });
});

test("activation bootstrap refuses rollback, pending, stale and mismatched identity", () => {
  const changes = [
    (s) => {
      s.records = 2;
    },
    (s) => {
      s.sha256 = "broken";
    },
    (s) => {
      s.row.state = "PENDING";
    },
    (s) => {
      s.row.state = "ROLLED_BACK";
    },
    (s) => {
      s.row.active.sequence++;
    },
    (s) => {
      s.row.highestAcceptedSequence++;
    },
    (s) => {
      s.row.active.revision = "e".repeat(40);
    },
    (s) => {
      s.row.device = "other";
    },
    (s) => {
      s.row.project = "other";
    },
    (s) => {
      s.row.active.nativePairManifestSha256 = "e".repeat(64);
    },
    (s) => {
      delete s.row.nativeBootstrap;
    },
  ];
  for (const change of changes) {
    const s = snapshot();
    change(s);
    assert.throws(
      () => verifyNativeFirstActivationIdentity(s, original, sid),
      /WINDOWS_NATIVE_ACTIVATION_PACKAGE_UNVERIFIED/,
    );
  }
  assert.throws(
    () => verifyNativeFirstActivationIdentity(snapshot(), original, ""),
    /WINDOWS_NATIVE_ACTIVATION_PACKAGE_UNVERIFIED/,
  );
});

test("non-Windows activation inspection refuses before touching filesystem", async (t) => {
  if (process.platform === "win32")
    return t.skip("Windows requires a real protected root");
  await assert.rejects(
    inspectWindowsNativeFirstActivation("/nothing", {}, 1796372400),
    /WINDOWS_NATIVE_ACTIVATION_PACKAGE_UNVERIFIED/,
  );
});
