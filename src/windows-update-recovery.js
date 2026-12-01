import { parseWindowsUpdateJournal } from "./windows-update-journal.js";

function sameRelease(left, right) {
  return left?.revision === right.revision && left?.sequence === right.sequence;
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
    evidence.signedArtifactIdentityVerified !== true
  )
    return result("PENDING_CANDIDATE_IDENTITY_UNVERIFIED");
  return result("PENDING_CANDIDATE_HEALTH_OBSERVED");
}
