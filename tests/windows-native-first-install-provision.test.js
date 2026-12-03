import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import {
  buildNativeFirstProvisionInvocation,
  verifyNativeFirstProvisionReceipt,
} from "../src/windows-native-first-install-provision.js";

const revision = "a".repeat(40);
const identity = {
  sequence: 61,
  revision,
  archiveSha256: "b".repeat(64),
  manifestSha256: "c".repeat(64),
  nativePairManifestSha256: "d".repeat(64),
  nativePairCandidateName: "candidate-" + revision + "-Abc123",
  nativeRuntimeCandidateName: "candidate-" + revision + "-Def456",
  archiveBytes: 512,
};
const publicKey = createPublicKey({
  key: Buffer.from(
    "302a300506032b6570032100" +
      "e4a6e5cca2d8bc7135170247382213b67e014c78f2f10003486294ffd1c7fbb1",
    "hex",
  ),
  format: "der",
  type: "spki",
}).export({ format: "pem", type: "spki" });
const owner = {
  rawGrant: Buffer.from("{}"),
  detachedSignature: "a".repeat(86),
};

test("native provision invocation uses exact candidate and two stdin lines", () => {
  const command = buildNativeFirstProvisionInvocation(
    identity,
    owner,
    publicKey,
  );
  assert.equal(command.args.length, 10);
  assert.equal(command.args[0], "provision-first-with-grant");
  assert.equal(command.args[1], "61");
  assert.equal(command.args[6], identity.nativePairCandidateName);
  assert.equal(command.args[7], identity.nativeRuntimeCandidateName);
  assert.equal(command.args[8], "512");
  assert.equal(
    command.input.toString(),
    "{}\n" + owner.detachedSignature + "\n",
  );
  assert.throws(
    () =>
      buildNativeFirstProvisionInvocation(
        {
          ...identity,
          nativeRuntimeCandidateName: identity.nativePairCandidateName,
        },
        owner,
        publicKey,
      ),
    /WINDOWS_NATIVE_FIRST_PROVISION_UNVERIFIED/,
  );
  assert.throws(
    () =>
      buildNativeFirstProvisionInvocation(
        identity,
        { ...owner, rawGrant: Buffer.from("{}\n") },
        publicKey,
      ),
    /WINDOWS_NATIVE_FIRST_PROVISION_UNVERIFIED/,
  );
});

test("dormant receipt requires exact journal readback and never proves LIVE", () => {
  const proposal = { sha256: "e".repeat(64), nativePairIdentity: identity };
  const observed = {
    sha256: proposal.sha256,
    records: 1,
    row: { state: "READY", nativeBootstrap: identity },
  };
  const result = {
    status: 0,
    stderr: "",
    stdout:
      "SUPERVISOR_V2_FIRST_DORMANT_REGISTRATION=VERIFIED\r\n" +
      "ACTIVATION_VERIFIED=NO\r\nAGENT_HEALTH_VERIFIED=NO\r\n",
  };
  const receipt = verifyNativeFirstProvisionReceipt(result, proposal, observed);
  assert.equal(receipt.dormantRegistrationVerified, true);
  assert.equal(receipt.activationVerified, false);
  assert.equal(receipt.agentHealthVerified, false);
  assert.throws(
    () =>
      verifyNativeFirstProvisionReceipt(result, proposal, {
        ...observed,
        sha256: "f".repeat(64),
      }),
    /WINDOWS_NATIVE_FIRST_PROVISION_UNVERIFIED/,
  );
  assert.throws(
    () =>
      verifyNativeFirstProvisionReceipt(
        { ...result, stdout: result.stdout + "LIVE=YES\n" },
        proposal,
        observed,
      ),
    /WINDOWS_NATIVE_FIRST_PROVISION_UNVERIFIED/,
  );
});
