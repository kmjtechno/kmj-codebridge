import { parseWindowsUpdateJournal } from "./windows-update-journal.js";

function sameRelease(left, right) {
  return left?.revision === right.revision && left?.sequence === right.sequence;
}

// Native V2 recovery may finalize an already-reserved pair only when BOTH
// actual image identities still bind to the same Elite-signed pair manifest.
// Old runtime-only journal entries remain recognizable, never upgraded into
// a native-pair receipt by assumption.
export function nativePairHealthMatches(evidence, candidate) {
  if (!candidate?.nativePairManifestSha256) return true;
  return (
    evidence?.nativePairManifestSha256 === candidate.nativePairManifestSha256 &&
    // Pending native releases must bind to the exact protected slot; active
    // READY records carry the manifest digest, not an ephemeral stage path.
    (!candidate.archiveSha256 ||
      (typeof candidate.nativePairCandidateName === "string" &&
        evidence.nativePairCandidateName ===
          candidate.nativePairCandidateName &&
        evidence.nativeRuntimeCandidateName ===
          candidate.nativeRuntimeCandidateName)) &&
    evidence.nativeSupervisorProcessIdentityVerified === true &&
    evidence.nativeRuntimeProcessIdentityVerified === true &&
    evidence.nativeOwnerControlFileIdentityVerified === true
  );
}

// This local recovery classifier never clears a sticky lock, advances a
// watermark, resumes jobs, starts a process or writes a journal. A fresh
// native process/health observation must be supplied independently of the
// configured installation marker. No caller-selected recovery action.
export function classifyWindowsUpdateRecovery(value, evidence) {
  const journal = parseWindowsUpdateJournal(value);
  const base = {
    device: journal.device,
    project: journal.project,
    journalState: journal.state,
    highestAcceptedSequence: journal.highestAcceptedSequence,
    activationAttempted: false,
    journalWritten: false,
    jobsResumed: false,
    lockCleared: false,
    recoveryAuthorized: false,
  };
  const result = (state) => ({ ...base, state });
  if (
    evidence?.authenticated !== true ||
    evidence.processIdentityVerified !== true ||
    evidence.catalogVerified !== true ||
    evidence.device !== journal.device ||
    evidence.project !== journal.project ||
    evidence.freshObservationVerified !== true
  )
    return result("LIVE_HEALTH_UNVERIFIED");
  const active = sameRelease(evidence, journal.active);
  if (active && !nativePairHealthMatches(evidence, journal.active))
    return result("ACTIVE_NATIVE_PAIR_IDENTITY_UNVERIFIED");
  if (journal.state === "READY")
    return result(active ? "READY_HEALTH_OBSERVED" : "ACTIVE_RUNTIME_MISMATCH");
  if (journal.state === "ROLLED_BACK")
    return result(
      active ? "ROLLBACK_HEALTH_OBSERVED" : "ACTIVE_RUNTIME_MISMATCH",
    );
  if (
    evidence.admissionClosed !== true ||
    evidence.admissionOpen !== false ||
    evidence.activeJobs !== 0 ||
    evidence.queuedJobs !== 0
  )
    return result("PENDING_ADMISSION_UNVERIFIED");
  if (active) return result("PENDING_PREVIOUS_RUNTIME_OBSERVED");
  if (!sameRelease(evidence, journal.candidate))
    return result("PENDING_UNKNOWN_RUNTIME");
  if (
    evidence.manifestSha256 !== journal.candidate.manifestSha256 ||
    evidence.archiveSha256 !== journal.candidate.archiveSha256 ||
    evidence.archiveBytes !== journal.candidate.archiveBytes ||
    evidence.signedArtifactIdentityVerified !== true ||
    !nativePairHealthMatches(evidence, journal.candidate)
  )
    return result("PENDING_CANDIDATE_IDENTITY_UNVERIFIED");
  return result("PENDING_CANDIDATE_HEALTH_OBSERVED");
}
