import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  prepareWindowsNativePairManifestForSigning,
  verifyWindowsNativePairPublicationCandidate,
} from "../src/windows-native-pair-publication.js";
import {
  parseWindowsNativePairManifest,
  verifyWindowsNativePairBytes,
} from "../src/windows-native-signed-pair.js";

function executable(tag) {
  // Synthetic header only; never a runnable executable or CI artifact.
  const bytes = Buffer.alloc(256);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(0x0002, 86);
  bytes.writeUInt16LE(0x20b, 88);
  bytes[255] = tag;
  return bytes;
}

const artifacts = {
  runtimeArchive: Buffer.from("fixture archive"),
  supervisorExe: executable(1),
  ownerControlExe: executable(2),
};
const plan = {
  state: "NEW_SIGNED_RELEASE_CANDIDATE",
  revision: "a".repeat(40),
  sequence: 61,
  archiveSha256: createHash("sha256")
    .update(artifacts.runtimeArchive)
    .digest("hex"),
  archiveBytes: artifacts.runtimeArchive.length,
};

test("canonical unsigned pair preparation matches device verifier", () => {
  const prepared = prepareWindowsNativePairManifestForSigning(plan, artifacts);
  const parsed = parseWindowsNativePairManifest(prepared.rawManifest, plan);
  assert.equal(
    verifyWindowsNativePairBytes(parsed, artifacts).componentBytesVerified,
    true,
  );
  assert.equal(prepared.eliteSignatureVerified, false);
  assert.equal(prepared.publicationAuthorized, false);
  assert.equal(prepared.activationAttempted, false);
  assert.deepEqual(
    prepareWindowsNativePairManifestForSigning(plan, artifacts),
    prepared,
  );
});

test("publication preparation rejects mixed runtime or malformed native pair", () => {
  for (const invalid of [
    { ...artifacts, runtimeArchive: Buffer.from("different archive") },
    { ...artifacts, supervisorExe: artifacts.ownerControlExe },
    { ...artifacts, supervisorExe: Buffer.alloc(256) },
    { ...artifacts, supervisorExe: Buffer.alloc(1024 * 1024 + 1) },
    { ...artifacts, extra: Buffer.from("unknown") },
  ]) {
    assert.throws(() =>
      prepareWindowsNativePairManifestForSigning(plan, invalid),
    );
  }
  assert.throws(() =>
    prepareWindowsNativePairManifestForSigning(
      { ...plan, state: "CURRENT_ACCEPTED_REVISION" },
      artifacts,
    ),
  );
});

test("publication preflight rejects foreign signer and noncanonical bytes", () => {
  const { rawManifest } = prepareWindowsNativePairManifestForSigning(
    plan,
    artifacts,
  );
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const signature = sign(null, rawManifest, privateKey).toString("base64url");
  assert.throws(() =>
    verifyWindowsNativePairPublicationCandidate(
      plan,
      artifacts,
      rawManifest,
      signature,
      pem,
    ),
  );
  assert.throws(() =>
    verifyWindowsNativePairPublicationCandidate(
      plan,
      artifacts,
      Buffer.concat([rawManifest, Buffer.from("\n")]),
      signature,
      pem,
    ),
  );
});
