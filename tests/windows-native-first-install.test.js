import test from "node:test";
import assert from "node:assert/strict";
import {
  planWindowsNativeFirstInstallRow,
  prepareWindowsNativeFirstInstallJournal,
} from "../src/windows-native-first-install.js";

const revision = "a".repeat(40);
const release = {
  sequence: 62,
  revision,
  sha256: "b".repeat(64),
  manifestSha256: "c".repeat(64),
  bytes: 512,
};
const scope = { device: "p520", project: "codebridge" };
const stages = {
  nativePairCandidateName: "candidate-" + revision + "-Abc123",
  nativeRuntimeCandidateName: "candidate-" + revision + "-Def456",
};

test("initial native journal proposal binds both signed slots and exact feed identity", () => {
  const first = planWindowsNativeFirstInstallRow(
    scope,
    release,
    "d".repeat(64),
    stages,
  );
  const line = JSON.parse(first.bytes.toString("utf8"));
  assert.equal(line.state, "READY");
  assert.equal(line.highestAcceptedSequence, 62);
  assert.equal(
    line.nativeBootstrap.nativePairCandidateName,
    stages.nativePairCandidateName,
  );
  assert.equal(
    line.nativeBootstrap.nativeRuntimeCandidateName,
    stages.nativeRuntimeCandidateName,
  );
  assert.equal(line.nativeBootstrap.manifestSha256, release.manifestSha256);
  assert.equal(first.signatureVerified, false);
  assert.equal(first.journalWritten, false);
  assert.equal(first.activationAuthorized, false);
});

test("wrong scope, missing source, aliased stages and oversized archive cannot bootstrap", () => {
  const bad = [
    [scope, { ...release, sequence: 0 }, stages],
    [scope, { ...release, bytes: 64 * 1024 * 1024 + 1 }, stages],
    [{ ...scope, device: "../p520" }, release, stages],
    [
      scope,
      release,
      { ...stages, nativeRuntimeCandidateName: stages.nativePairCandidateName },
    ],
    [
      scope,
      release,
      {
        ...stages,
        nativeRuntimeCandidateName: "candidate-" + revision + "-aBC123",
      },
    ],
    [
      scope,
      release,
      {
        ...stages,
        nativePairCandidateName: "candidate-" + "f".repeat(40) + "-Abc123",
      },
    ],
  ];
  for (const [testScope, testRelease, testStages] of bad) {
    assert.throws(
      () =>
        planWindowsNativeFirstInstallRow(
          testScope,
          testRelease,
          "d".repeat(64),
          testStages,
        ),
      /WINDOWS_NATIVE_FIRST_INSTALL_UNVERIFIED/,
    );
  }
});

test("missing Elite-signed runtime, native pair or owner grant refuses bootstrap", () => {
  assert.throws(
    () =>
      prepareWindowsNativeFirstInstallJournal({
        scope,
        releaseEvidence: {
          rawManifest: Buffer.from("{}"),
          detachedSignature: "a".repeat(86),
        },
        pairEvidence: {
          rawManifest: Buffer.from("{}"),
          detachedSignature: "a".repeat(86),
          artifacts: {},
        },
        ownerEvidence: {
          rawGrant: Buffer.from("{}"),
          detachedSignature: "a".repeat(86),
          expected: {},
        },
        stages,
        trustedPublicKeyPem: "not-a-key",
        now: 1796290000,
      }),
    /WINDOWS_NATIVE_FIRST_INSTALL_UNVERIFIED/,
  );
});
