import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { prepareNativeMainPairManifest } from "../src/windows-native-main-pair-candidate.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function exe(marker) {
  const bytes = Buffer.alloc(256);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(2, 86);
  bytes.writeUInt16LE(0x20b, 88);
  bytes[255] = marker;
  return bytes;
}

function fixture() {
  const revision = "a".repeat(40);
  const artifacts = {
    runtimeArchive: Buffer.from("disposable runtime bytes"),
    supervisorExe: exe(1),
    ownerControlExe: exe(2),
  };
  const entry = (name, bytes) => ({
    name,
    bytes: bytes.length,
    sha256: hash(bytes),
  });
  return {
    expectedRevision: revision,
    expectedRunId: "123",
    expectedRunAttempt: "1",
    runtimePlan: {
      state: "NEW_SIGNED_RELEASE_CANDIDATE",
      sequence: 61,
      revision,
      archiveSha256: hash(artifacts.runtimeArchive),
      archiveBytes: artifacts.runtimeArchive.length,
    },
    artifacts,
    receipt: {
      schema: "kmj-native-v2-main-candidate-v1",
      repository: "kmjtechno/kmj-codebridge",
      sourceRef: "refs/heads/main",
      checkoutSha: revision,
      runId: "123",
      runAttempt: "1",
      platform: "win32-x64",
      signed: false,
      ownerApproved: false,
      eligibleForSigning: false,
      installationAuthorized: false,
      activationVerified: false,
      components: [
        entry("kmj-supervisor-v2.exe", artifacts.supervisorExe),
        entry("kmj-supervisorctl.exe", artifacts.ownerControlExe),
      ],
    },
  };
}

test("exact main candidate prepares canonical unsigned bytes only", () => {
  const input = fixture();
  const result = prepareNativeMainPairManifest(input);
  const row = JSON.parse(result.raw.toString("utf8"));
  assert.deepEqual(Object.keys(row), [
    "schema",
    "keyId",
    "platform",
    "sequence",
    "revision",
    "components",
  ]);
  assert.deepEqual(Object.keys(row.components), [
    "runtimeArchive",
    "supervisorExe",
    "ownerControlExe",
  ]);
  assert.equal(result.manifestSha256, hash(result.raw));
  assert.equal(result.candidateBytesMatched, true);
  assert.equal(result.independentCiVerified, false);
  assert.equal(result.signingAuthorized, false);
  assert.equal(result.installationAuthorized, false);
  assert.equal(result.activationVerified, false);
});

test("wrong run, role, revision or unsigned status fails closed", () => {
  for (const mutate of [
    (x) => (x.receipt.runId = "124"),
    (x) => (x.receipt.runAttempt = "2"),
    (x) => (x.receipt.sourceRef = "refs/heads/feature"),
    (x) => (x.receipt.checkoutSha = "b".repeat(40)),
    (x) => (x.receipt.eligibleForSigning = true),
    (x) => (x.receipt.ownerApproved = true),
    (x) => (x.receipt.signed = true),
    (x) => (x.receipt.components[1] = x.receipt.components[0]),
    (x) => (x.artifacts.supervisorExe[255] = 3),
    (x) => (x.runtimePlan.archiveSha256 = "e".repeat(64)),
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => prepareNativeMainPairManifest(input));
  }
});
