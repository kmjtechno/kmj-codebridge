// Fail-closed Windows native signed update adapter unifying V2 Supervisor
// readiness, MSI first-activation identity, and durable rollback verification.
// Never weakens legacy HMAC Supervisor checks or claims live installation.
import { evaluateWindowsV2Readiness } from "./windows-native-v2-bridge.js";
import { classifyWindowsUpdateRecovery } from "./windows-update-recovery.js";
import { verifyNativeFirstActivationIdentity } from "./windows-native-msi-admission.js";

export const WINDOWS_NATIVE_ADAPTER_SCHEMA =
  "kmj.codebridge.windows-native-adapter.v1";

const HEX40 = /^[a-f0-9]{40}$/;

function dedupeBlockers(items) {
  return [...new Set(items)];
}

export function evaluateWindowsNativeAdapterReadiness({
  ctlStatus,
  signedCandidate,
  rollbackState,
  agentHealth,
  firstInstallSnapshot,
  firstInstallOriginal,
  ownerSid,
  recoveryJournal,
  recoveryEvidence,
} = {}) {
  const v2 = evaluateWindowsV2Readiness({
    ctlStatus,
    signedCandidate,
    rollbackState,
    agentHealth,
  });
  const blockers = [...v2.blockers];

  let installerAdmissionVerified = false;
  try {
    verifyNativeFirstActivationIdentity(
      firstInstallSnapshot,
      firstInstallOriginal,
      ownerSid,
    );
    installerAdmissionVerified = true;
  } catch {
    blockers.push("WINDOWS_MSI_FIRST_ACTIVATION_IDENTITY_UNVERIFIED");
  }

  let recoveryState = "RECOVERY_UNVERIFIED";
  let recoveryHealthy = false;
  try {
    const recovery = classifyWindowsUpdateRecovery(
      recoveryJournal,
      recoveryEvidence,
    );
    recoveryState = recovery.state;
    recoveryHealthy =
      recovery.state === "READY_HEALTH_OBSERVED" ||
      recovery.state === "ROLLBACK_HEALTH_OBSERVED";
  } catch {
    recoveryState = "RECOVERY_UNVERIFIED";
    recoveryHealthy = false;
  }
  if (!recoveryHealthy) {
    blockers.push("WINDOWS_RECOVERY_STATE_UNVERIFIED");
  }

  const uniqueBlockers = dedupeBlockers(blockers);
  const durableRollbackVerified = !v2.blockers.includes(
    "WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED",
  );
  const ready = uniqueBlockers.length === 0;

  return Object.freeze({
    schema: WINDOWS_NATIVE_ADAPTER_SCHEMA,
    platform: "win32",
    state: ready ? "READY_ATTESTED" : "BLOCKED",
    adapterInstalled:
      v2.scmState === "RUNNING" && v2.activationVerified === true,
    installerAdmissionVerified,
    durableRollbackVerified,
    recoveryState,
    updateSupported: ready,
    rollbackSupported: durableRollbackVerified && recoveryHealthy,
    activationAuthorized: false,
    blockers: Object.freeze(uniqueBlockers),
  });
}

export function planWindowsNativeRollbackVerification({
  journal,
  previousHealthy,
  recoveryEvidence,
} = {}) {
  const blockers = [];
  const prevSeq = previousHealthy?.sequence;
  const prevRev = previousHealthy?.revision;
  const durable = previousHealthy?.journalDurable === true;

  if (
    !Number.isSafeInteger(prevSeq) ||
    prevSeq < 1 ||
    typeof prevRev !== "string" ||
    !HEX40.test(prevRev) ||
    !durable
  ) {
    blockers.push("WINDOWS_DURABLE_ROLLBACK_BASELINE_INVALID");
  }

  let recoveryState = "RECOVERY_UNVERIFIED";
  let highestAcceptedSequence = null;
  try {
    const recovery = classifyWindowsUpdateRecovery(journal, recoveryEvidence);
    recoveryState = recovery.state;
    highestAcceptedSequence = recovery.highestAcceptedSequence;
    const healthyState =
      recovery.state === "ROLLBACK_HEALTH_OBSERVED" ||
      recovery.state === "READY_HEALTH_OBSERVED";
    if (!healthyState) {
      blockers.push("WINDOWS_ROLLBACK_HEALTH_NOT_OBSERVED");
    }
    if (
      Number.isSafeInteger(prevSeq) &&
      recovery.highestAcceptedSequence < prevSeq
    ) {
      blockers.push("WINDOWS_ROLLBACK_SEQUENCE_MISMATCH");
    }
  } catch {
    blockers.push("WINDOWS_ROLLBACK_JOURNAL_UNVERIFIED");
  }

  if (
    journal?.active?.revision !== prevRev ||
    journal?.active?.sequence !== prevSeq
  ) {
    blockers.push("WINDOWS_ROLLBACK_ACTIVE_POINTER_MISMATCH");
  }

  const uniqueBlockers = dedupeBlockers(blockers);
  const verified = uniqueBlockers.length === 0;
  return Object.freeze({
    schema: WINDOWS_NATIVE_ADAPTER_SCHEMA,
    verified,
    state: verified ? "ROLLBACK_VERIFIED" : "BLOCKED",
    recoveryState,
    previousSequence: Number.isSafeInteger(prevSeq) ? prevSeq : null,
    previousRevision: typeof prevRev === "string" ? prevRev : null,
    highestAcceptedSequence,
    journalWritten: false,
    lockCleared: false,
    activationAuthorized: false,
    blockers: Object.freeze(uniqueBlockers),
  });
}
