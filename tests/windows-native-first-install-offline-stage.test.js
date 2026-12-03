import test from "node:test";
import assert from "node:assert/strict";
import {
  stageOfflineNativeFirstInstall,
  verifyOfflineNativeFirstStageEvidence,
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
