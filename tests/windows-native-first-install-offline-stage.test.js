import test from "node:test";
import { prepareNativeOwnerGrant } from "../src/windows-native-owner-grant.js";
import assert from "node:assert/strict";
import {
  stageOfflineNativeFirstInstall,
  verifyOfflineNativeFirstStageEvidence,
  verifyRetainedNativeFirstInstallEvidence,
} from "../src/windows-native-first-install-offline-stage.js";

test("offline first install refuses missing signed evidence", () => {
  for (const input of [null, {}, { scope: { device: "p520" } }]) {
    assert.throws(
      () => verifyOfflineNativeFirstStageEvidence(input, 1796290000),
      /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
    );
  }
});

test("offline first install cannot stage an unsigned package", async () => {
  await assert.rejects(
    stageOfflineNativeFirstInstall("not-a-workspace", {
      scope: { device: "p520", project: "codebridge" },
      releaseEvidence: {
        rawManifest: Buffer.from("{}"),
        detachedSignature: "a".repeat(86),
      },
      pairEvidence: {
        rawManifest: Buffer.from("{}"),
        detachedSignature: "a".repeat(86),
        artifacts: {},
      },
      ownerEvidence: {},
      trustedPublicKeyPem: "not-a-key",
    }),
    /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
  );
});

test("retained bootstrap refuses invalid, unsigned and future-dated signed history", () => {
  for (const input of [
    null,
    {},
    { ownerEvidence: { rawGrant: Buffer.from("{}") } },
  ]) {
    assert.throws(
      () => verifyRetainedNativeFirstInstallEvidence(input, 1796290000),
      /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
    );
  }
  const rawGrant = prepareNativeOwnerGrant({
    device: "kmj-p520-test",
    project: "kmj-codebridge",
    ownerSid: "S-1-5-21-2734629729-2540821879-3715402744-1001",
    enrollmentId: "0123456789abcdef0123456789abcdef",
    sequence: 61,
    revision: "a".repeat(40),
    issuedAt: 1796290000,
    expiresAt: 1796293600,
  });
  const invalid = {
    ownerEvidence: { rawGrant, detachedSignature: "a".repeat(86) },
  };
  assert.throws(
    () => verifyRetainedNativeFirstInstallEvidence(invalid, 1796289999),
    /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
  );
  // An expired grant may only be historical evidence, never a valid signature
  // or an independent right to install or activate a service.
  assert.throws(
    () => verifyRetainedNativeFirstInstallEvidence(invalid, 1796390000),
    /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
  );
  assert.throws(
    () => verifyOfflineNativeFirstStageEvidence(invalid, 1796390000),
    /WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED/,
  );
});
