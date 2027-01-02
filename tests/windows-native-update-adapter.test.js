import assert from "node:assert/strict";
import test from "node:test";
import {
  WINDOWS_NATIVE_ADAPTER_SCHEMA,
  evaluateWindowsNativeAdapterReadiness,
  planWindowsNativeRollbackVerification,
} from "../src/windows-native-update-adapter.js";

const REV_A = "a".repeat(40);
const REV_B = "b".repeat(40);
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_3 = "3".repeat(64);
const PAIR_DIGEST = "4".repeat(64);
const OWNER_SID = "S-1-5-21-1000000000-2000000000-3000000000-1001";

function validAdapterInputs() {
  const readyJournal = {
    schema: 1,
    state: "READY",
    device: "win-device",
    project: "kmj-codebridge",
    highestAcceptedSequence: 61,
    active: {
      sequence: 61,
      revision: REV_A,
      nativePairManifestSha256: PAIR_DIGEST,
    },
    nativeBootstrap: {
      sequence: 61,
      revision: REV_A,
      archiveSha256: HASH_1,
      manifestSha256: HASH_2,
      archiveBytes: 4096,
      nativePairManifestSha256: PAIR_DIGEST,
      nativePairCandidateName: `candidate-${REV_A}-pair01`,
      nativeRuntimeCandidateName: `candidate-${REV_A}-rntm01`,
    },
  };
  return {
    ctlStatus: {
      valid: true,
      blocked: false,
      scmState: "RUNNING",
      pathCorrelatedReadOnly: true,
      pidCorrelated: 4242,
      activationVerified: true,
    },
    signedCandidate: {
      sequence: 62,
      revision: REV_B,
      manifestSha256: HASH_3,
      ed25519Verified: true,
    },
    rollbackState: {
      previousHealthySequence: 61,
      previousRevision: REV_A,
      journalDurable: true,
    },
    agentHealth: {
      authenticatedAgentRuntime: true,
      fixedGatewayHealth: true,
      processIdentityVerified: true,
      observationAgeMs: 250,
    },
    firstInstallSnapshot: {
      records: 1,
      sha256: HASH_1,
      row: readyJournal,
    },
    firstInstallOriginal: {
      device: "win-device",
      project: "kmj-codebridge",
      pairDigest: PAIR_DIGEST,
      plan: { sequence: 61, revision: REV_A },
    },
    ownerSid: OWNER_SID,
    recoveryJournal: readyJournal,
    recoveryEvidence: {
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      device: "win-device",
      project: "kmj-codebridge",
      sequence: 61,
      revision: REV_A,
      nativePairManifestSha256: PAIR_DIGEST,
      nativeSupervisorProcessIdentityVerified: true,
      nativeRuntimeProcessIdentityVerified: true,
      nativeOwnerControlFileIdentityVerified: true,
    },
  };
}

test("windows native adapter fails closed on missing inputs", () => {
  const result = evaluateWindowsNativeAdapterReadiness();
  assert.equal(result.schema, WINDOWS_NATIVE_ADAPTER_SCHEMA);
  assert.equal(result.platform, "win32");
  assert.equal(result.state, "BLOCKED");
  assert.equal(result.adapterInstalled, false);
  assert.equal(result.installerAdmissionVerified, false);
  assert.equal(result.durableRollbackVerified, false);
  assert.equal(result.updateSupported, false);
  assert.equal(result.activationAuthorized, false);
  assert.ok(
    result.blockers.includes("WINDOWS_V2_SERVICE_NOT_ACTIVE_AND_ATTESTED"),
  );
  assert.ok(
    result.blockers.includes(
      "WINDOWS_MSI_FIRST_ACTIVATION_IDENTITY_UNVERIFIED",
    ),
  );
  assert.ok(result.blockers.includes("WINDOWS_RECOVERY_STATE_UNVERIFIED"));
});

test("windows native adapter reports READY_ATTESTED without activation", () => {
  const result = evaluateWindowsNativeAdapterReadiness(validAdapterInputs());
  assert.equal(result.state, "READY_ATTESTED");
  assert.equal(result.adapterInstalled, true);
  assert.equal(result.installerAdmissionVerified, true);
  assert.equal(result.durableRollbackVerified, true);
  assert.equal(result.recoveryState, "READY_HEALTH_OBSERVED");
  assert.equal(result.updateSupported, true);
  assert.equal(result.rollbackSupported, true);
  assert.equal(result.activationAuthorized, false);
  assert.deepEqual(result.blockers, []);
});

test("windows native adapter blocks on invalid MSI owner SID", () => {
  const inputs = validAdapterInputs();
  inputs.ownerSid = "S-1-5";
  const result = evaluateWindowsNativeAdapterReadiness(inputs);
  assert.equal(result.state, "BLOCKED");
  assert.equal(result.installerAdmissionVerified, false);
  assert.ok(
    result.blockers.includes(
      "WINDOWS_MSI_FIRST_ACTIVATION_IDENTITY_UNVERIFIED",
    ),
  );
});

test("windows native rollback plan verifies durable rolled-back state", () => {
  const journal = {
    schema: 1,
    state: "ROLLED_BACK",
    device: "win-device",
    project: "kmj-codebridge",
    highestAcceptedSequence: 62,
    active: {
      sequence: 61,
      revision: REV_A,
      nativePairManifestSha256: PAIR_DIGEST,
    },
    candidate: {
      sequence: 62,
      revision: REV_B,
      archiveSha256: HASH_1,
      manifestSha256: HASH_2,
      archiveBytes: 4096,
      nativePairManifestSha256: PAIR_DIGEST,
      nativePairCandidateName: `candidate-${REV_B}-pair02`,
      nativeRuntimeCandidateName: `candidate-${REV_B}-rntm02`,
    },
  };
  const evidence = {
    authenticated: true,
    processIdentityVerified: true,
    catalogVerified: true,
    freshObservationVerified: true,
    device: "win-device",
    project: "kmj-codebridge",
    sequence: 61,
    revision: REV_A,
    nativePairManifestSha256: PAIR_DIGEST,
    nativeSupervisorProcessIdentityVerified: true,
    nativeRuntimeProcessIdentityVerified: true,
    nativeOwnerControlFileIdentityVerified: true,
  };
  const plan = planWindowsNativeRollbackVerification({
    journal,
    previousHealthy: {
      sequence: 61,
      revision: REV_A,
      journalDurable: true,
    },
    recoveryEvidence: evidence,
  });
  assert.equal(plan.verified, true);
  assert.equal(plan.state, "ROLLBACK_VERIFIED");
  assert.equal(plan.recoveryState, "ROLLBACK_HEALTH_OBSERVED");
  assert.equal(plan.highestAcceptedSequence, 62);
  assert.equal(plan.journalWritten, false);
  assert.equal(plan.lockCleared, false);
  assert.equal(plan.activationAuthorized, false);
  assert.deepEqual(plan.blockers, []);
});

test("windows native rollback plan blocks on unverified evidence", () => {
  const plan = planWindowsNativeRollbackVerification({
    journal: null,
    previousHealthy: {
      sequence: 61,
      revision: REV_A,
      journalDurable: false,
    },
    recoveryEvidence: { authenticated: false },
  });
  assert.equal(plan.verified, false);
  assert.equal(plan.state, "BLOCKED");
  assert.ok(
    plan.blockers.includes("WINDOWS_DURABLE_ROLLBACK_BASELINE_INVALID"),
  );
  assert.ok(plan.blockers.includes("WINDOWS_ROLLBACK_JOURNAL_UNVERIFIED"));
  assert.ok(plan.blockers.includes("WINDOWS_ROLLBACK_ACTIVE_POINTER_MISMATCH"));
});
