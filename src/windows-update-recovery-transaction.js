import {
  classifyWindowsUpdateRecovery,
  nativePairHealthMatches,
} from "./windows-update-recovery.js";
import { parseWindowsUpdateJournal } from "./windows-update-journal.js";

function requireEvidence(ok) {
  if (!ok) throw new Error("WINDOWS_PENDING_RECOVERY_UNVERIFIED");
}

function matches(receipt, row, release) {
  return (
    receipt?.device === row.device &&
    receipt?.project === row.project &&
    receipt?.revision === release.revision &&
    receipt?.sequence === release.sequence
  );
}

function candidateIdentity(receipt, candidate) {
  return (
    receipt.signedArtifactIdentityVerified === true &&
    receipt.archiveSha256 === candidate.archiveSha256 &&
    receipt.manifestSha256 === candidate.manifestSha256 &&
    receipt.archiveBytes === candidate.archiveBytes &&
    nativePairHealthMatches(receipt, candidate)
  );
}

// Trusted native recovery adapter only. It must independently own the
// protected recovery lock and authenticate the actual running process.
// This does not clear a stale lock, launch/stop a process or retry a sequence.
// An unobservable runtime remains fenced for owner-local reconciliation.
export async function reconcileWindowsPendingUpdate(adapter) {
  return adapter.withExclusiveRecoveryLock(async () => {
    const snapshot = await adapter.readProtectedRecoveryJournal();
    requireEvidence(
      snapshot?.protected === true &&
        snapshot.durable === true &&
        typeof snapshot.sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(snapshot.sha256),
    );
    const row = parseWindowsUpdateJournal(snapshot.row);
    requireEvidence(row.state === "PENDING");
    const before = await adapter.readHealth();
    const observed = classifyWindowsUpdateRecovery(row, before);
    const activated = observed.state === "PENDING_CANDIDATE_HEALTH_OBSERVED";
    requireEvidence(
      activated || observed.state === "PENDING_PREVIOUS_RUNTIME_OBSERVED",
    );
    const active = activated ? row.candidate : row.active;
    const state = activated ? "ACTIVATED" : "ROLLED_BACK";
    // Bind finalization to the existing exact pending snapshot. No new
    // reservation, watermark reset or process restart is allowed.
    const recorded = await adapter.finishPendingRecovery(snapshot.sha256, {
      state,
      active: { sequence: active.sequence, revision: active.revision },
      device: row.device,
      project: row.project,
    });
    requireEvidence(
      matches(recorded, row, active) &&
        recorded.state === state &&
        recorded.pending === false &&
        recorded.protected === true &&
        recorded.durable === true &&
        recorded.highestAcceptedSequence === row.highestAcceptedSequence &&
        recorded.archiveSha256 === row.candidate.archiveSha256 &&
        recorded.manifestSha256 === row.candidate.manifestSha256 &&
        recorded.archiveBytes === row.candidate.archiveBytes &&
        (row.candidate.nativePairManifestSha256 === undefined ||
          (recorded.nativePairManifestSha256 ===
            row.candidate.nativePairManifestSha256 &&
            recorded.nativePairCandidateName ===
              row.candidate.nativePairCandidateName &&
            recorded.nativeRuntimeCandidateName ===
              row.candidate.nativeRuntimeCandidateName)),
    );
    const closed = await adapter.readHealth();
    const closedObservation = classifyWindowsUpdateRecovery(row, closed);
    requireEvidence(closedObservation.state === observed.state);
    const resumed = await adapter.resumeJobs();
    requireEvidence(
      matches(resumed, row, active) &&
        resumed.admissionOpen === true &&
        resumed.admissionClosed === false,
    );
    const final = await adapter.readHealth();
    requireEvidence(
      matches(final, row, active) &&
        final.authenticated === true &&
        final.processIdentityVerified === true &&
        final.catalogVerified === true &&
        final.freshObservationVerified === true &&
        final.admissionOpen === true &&
        final.admissionClosed === false &&
        // A restored previous signed pair also needs fresh post-resume
        // native process identity proof; a rollback acknowledgment alone
        // never authorizes resumed work on an unknown Supervisor image.
        nativePairHealthMatches(final, active) &&
        (!activated || candidateIdentity(final, row.candidate)),
    );
    return {
      state,
      revision: active.revision,
      sequence: active.sequence,
      highestAcceptedSequence: row.highestAcceptedSequence,
      recoveryHealthVerified: true,
      activationAttempted: false,
      restartAttempted: false,
    };
  });
}
