// Local trusted updater orchestration only. The adapter owns the Windows ACL,
// exclusive lock, durable journal, fixed process identity and verified archive.
// Never construct it from a gateway request or a caller-selected command.
import { verifyWindowsDrainReceipt } from "./windows-drain-receipt.js";
import { nativePairHealthMatches } from "./windows-update-recovery.js";

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function requireEvidence(ok, code) {
  if (ok !== true) throw new Error(code);
}

function releaseMatches(receipt, release) {
  return (
    receipt?.revision === release.revision &&
    receipt?.sequence === release.sequence
  );
}

function scopeMatches(receipt, scope) {
  return receipt?.device === scope.device && receipt?.project === scope.project;
}

function healthy(receipt, release, scope) {
  return (
    releaseMatches(receipt, release) &&
    receipt.authenticated === true &&
    receipt.processIdentityVerified === true &&
    receipt.catalogVerified === true &&
    receipt.freshObservationVerified === true &&
    scopeMatches(receipt, scope) &&
    // A previously installed native pair remains the identity baseline for
    // every later update, rollback and post-resume health observation.
    nativePairHealthMatches(receipt, release)
  );
}

// The candidate's exact signed artifact and native pair must agree at every
// observation, not merely when the terminal outcome is first recorded.
function candidateArtifactMatches(receipt, plan, pairIdentity) {
  return (
    receipt?.signedArtifactIdentityVerified === true &&
    receipt.archiveSha256 === plan.archiveSha256 &&
    receipt.manifestSha256 === plan.manifestSha256 &&
    receipt.archiveBytes === plan.archiveBytes &&
    (!pairIdentity ||
      nativePairHealthMatches(receipt, { ...plan, ...pairIdentity }))
  );
}

function admissionHeld(receipt, scope) {
  return (
    scopeMatches(receipt, scope) &&
    receipt.authenticated === true &&
    receipt.processIdentityVerified === true &&
    receipt.catalogVerified === true &&
    receipt.freshObservationVerified === true &&
    receipt.admissionClosed === true &&
    receipt.admissionOpen === false &&
    receipt.activeJobs === 0 &&
    receipt.queuedJobs === 0
  );
}

export async function runWindowsUpdateTransaction(adapter) {
  // Trusted native pair callers opt in before ANY staging/drain/reservation.
  // Legacy runtime-only transactions retain their existing separate path.
  const nativePairRequired = adapter.nativePairRequired === true;
  return adapter.withExclusiveLock(async () => {
    const baseline = await adapter.readProtectedBaseline();
    requireEvidence(
      baseline?.protected === true &&
        baseline.pending === false &&
        Number.isSafeInteger(baseline.sequence) &&
        baseline.sequence > 0 &&
        baseline.highestAcceptedSequence === baseline.sequence &&
        typeof baseline.revision === "string" &&
        SHA.test(baseline.revision) &&
        typeof baseline.device === "string" &&
        baseline.device.length > 0 &&
        typeof baseline.project === "string" &&
        baseline.project.length > 0,
      "WINDOWS_UPDATE_BASELINE_UNVERIFIED",
    );
    // Once a native signed Supervisor/runtime pair is active, a legacy
    // runtime-only updater cannot silently perform a partial cutover.
    requireEvidence(
      !baseline.nativePairManifestSha256 || nativePairRequired,
      "WINDOWS_UPDATE_NATIVE_PAIR_REQUIRED",
    );
    const before = await adapter.readHealth();
    requireEvidence(
      healthy(before, baseline, baseline),
      "WINDOWS_UPDATE_BASELINE_HEALTH_UNVERIFIED",
    );
    // An unattended tick should leave an authenticated busy runtime alone.
    // This is only an early deferral, never proof that a later drain is safe.
    if (
      before.admissionOpen === true &&
      before.admissionClosed === false &&
      Number.isSafeInteger(before.activeJobs) &&
      before.activeJobs >= 0 &&
      Number.isSafeInteger(before.queuedJobs) &&
      before.queuedJobs >= 0 &&
      (before.activeJobs > 0 || before.queuedJobs > 0)
    ) {
      return {
        state:
          before.activeJobs > 0
            ? "DEFERRED_ACTIVE_JOBS"
            : "DEFERRED_QUEUED_JOBS",
        sequence: baseline.sequence,
        revision: baseline.revision,
        activationAttempted: false,
      };
    }
    // Unknown or contradictory admission is not idle. Never perform archive
    // or dependency staging while the calibration gate cannot be established.
    requireEvidence(
      before.admissionOpen === true &&
        before.admissionClosed === false &&
        before.activeJobs === 0 &&
        before.queuedJobs === 0,
      "WINDOWS_UPDATE_INITIAL_ADMISSION_UNVERIFIED",
    );
    const plan = await adapter.inspectSignedFeed(baseline);
    if (
      plan?.state === "CURRENT_ACCEPTED_REVISION" &&
      releaseMatches(plan, baseline)
    ) {
      // Feed verification may take time. Never report the previously sampled
      // process as healthy after network I/O without a new exact observation.
      const current = await adapter.readHealth();
      requireEvidence(
        healthy(current, baseline, baseline) &&
          current.admissionOpen === true &&
          current.admissionClosed === false,
        "WINDOWS_UPDATE_CURRENT_HEALTH_UNVERIFIED",
      );
      return {
        state: "CURRENT_HEALTH_VERIFIED",
        sequence: baseline.sequence,
        revision: baseline.revision,
      };
    }
    requireEvidence(
      plan?.state === "NEW_SIGNED_RELEASE_CANDIDATE" &&
        plan.runningRevision === baseline.revision &&
        typeof plan.revision === "string" &&
        SHA.test(plan.revision) &&
        plan.revision !== baseline.revision &&
        Number.isSafeInteger(plan.sequence) &&
        plan.sequence > baseline.sequence &&
        typeof plan.archiveSha256 === "string" &&
        DIGEST.test(plan.archiveSha256) &&
        typeof plan.manifestSha256 === "string" &&
        DIGEST.test(plan.manifestSha256) &&
        Number.isSafeInteger(plan.archiveBytes) &&
        plan.archiveBytes > 0,
      "WINDOWS_UPDATE_CANDIDATE_UNVERIFIED",
    );
    const stage = await adapter.prepareVerifiedCandidate(plan);
    requireEvidence(
      releaseMatches(stage, plan) &&
        stage.archiveSha256 === plan.archiveSha256 &&
        stage.manifestSha256 === plan.manifestSha256 &&
        stage.archiveBytes === plan.archiveBytes &&
        stage.archiveVerified === true &&
        stage.postInstallSourceVerified === true &&
        stage.dependencyInventoryVerified === true &&
        stage.dependencyContentVerified === true &&
        stage.runtimePreflightVerified === true &&
        stage.protectedStageVerified === true,
      "WINDOWS_UPDATE_STAGE_UNVERIFIED",
    );
    const nativePairSha = stage.nativePairManifestSha256;
    if (nativePairRequired) {
      requireEvidence(
        stage.nativePairBytesVerified === true &&
          stage.nativePairAclSnapshotVerified === true &&
          stage.nativePairActivationAttempted === false &&
          typeof nativePairSha === "string" &&
          DIGEST.test(nativePairSha) &&
          typeof stage.nativePairCandidateName === "string" &&
          typeof stage.nativeRuntimeCandidateName === "string" &&
          stage.nativePairCandidateName.toLowerCase() !==
            stage.nativeRuntimeCandidateName.toLowerCase() &&
          new RegExp("^candidate-" + plan.revision + "-[A-Za-z0-9]{6}$").test(
            stage.nativePairCandidateName,
          ) &&
          new RegExp("^candidate-" + plan.revision + "-[A-Za-z0-9]{6}$").test(
            stage.nativeRuntimeCandidateName,
          ),
        "WINDOWS_NATIVE_PAIR_STAGE_UNVERIFIED",
      );
    }
    // Drain and hold the execution gate before reserving the watermark.
    const drained = await adapter.drainJobs();
    requireEvidence(
      drained?.admissionClosed === true &&
        drained.admissionOpen === false &&
        drained.activeJobs === 0 &&
        drained.queuedJobs === 0 &&
        scopeMatches(drained, baseline) &&
        releaseMatches(drained, baseline),
      "WINDOWS_UPDATE_JOBS_NOT_DRAINED",
    );
    const correlation = verifyWindowsDrainReceipt(
      drained.drainRequest,
      drained.drainReceipt,
      drained.nativeEvidence,
    );
    requireEvidence(
      correlation.cooperativeReceiptVerified === true &&
        correlation.nativeActivationVerified === false &&
        correlation.restartAuthorized === false,
      "WINDOWS_UPDATE_DRAIN_EVIDENCE_UNVERIFIED",
    );
    // An ambiguous reservation/commit must leave the gate closed. Never retry
    // a sequence automatically after activation has been attempted.
    const drainedHealth = await adapter.readHealth();
    requireEvidence(
      healthy(drainedHealth, baseline, baseline) &&
        admissionHeld(drainedHealth, baseline),
      "WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED",
    );
    const pairIdentity = nativePairRequired
      ? {
          nativePairManifestSha256: nativePairSha,
          nativePairCandidateName: stage.nativePairCandidateName,
          nativeRuntimeCandidateName: stage.nativeRuntimeCandidateName,
        }
      : undefined;
    const reserved = await adapter.reserveSequence(
      baseline,
      plan,
      pairIdentity,
    );
    requireEvidence(
      releaseMatches(reserved, plan) &&
        scopeMatches(reserved, baseline) &&
        reserved.manifestSha256 === plan.manifestSha256 &&
        reserved.archiveSha256 === plan.archiveSha256 &&
        reserved.archiveBytes === plan.archiveBytes &&
        reserved.durable === true &&
        reserved.protected === true &&
        reserved.pending === true &&
        (!nativePairRequired ||
          (reserved.nativePairManifestSha256 === nativePairSha &&
            reserved.nativePairCandidateName ===
              stage.nativePairCandidateName &&
            reserved.nativeRuntimeCandidateName ===
              stage.nativeRuntimeCandidateName)),
      "WINDOWS_UPDATE_RESERVATION_UNVERIFIED",
    );
    let result;
    try {
      await adapter.activatePreparedCandidate(plan, pairIdentity);
      const after = await adapter.readHealth();
      requireEvidence(
        healthy(after, plan, baseline) &&
          candidateArtifactMatches(after, plan, pairIdentity),
        "WINDOWS_UPDATE_CANDIDATE_HEALTH_UNVERIFIED",
      );
      requireEvidence(
        admissionHeld(after, baseline),
        "WINDOWS_UPDATE_CANDIDATE_ADMISSION_UNVERIFIED",
      );
      result = { state: "ACTIVATED", active: plan };
    } catch {
      try {
        // Never restart a runtime on an ambiguous or reopened job gate.
        // Independently re-observe admission even if activation threw.
        const recoveryGate = await adapter.readHealth();
        requireEvidence(
          admissionHeld(recoveryGate, baseline) &&
            (healthy(recoveryGate, baseline, baseline) ||
              (healthy(recoveryGate, plan, baseline) &&
                (!nativePairRequired ||
                  nativePairHealthMatches(recoveryGate, {
                    ...plan,
                    ...pairIdentity,
                  })))),
          "WINDOWS_UPDATE_ROLLBACK_ADMISSION_UNVERIFIED",
        );
        await adapter.restoreKnownGood(baseline);
        const restored = await adapter.readHealth();
        requireEvidence(
          healthy(restored, baseline, baseline) &&
            admissionHeld(restored, baseline),
          "WINDOWS_UPDATE_ROLLBACK_HEALTH_UNVERIFIED",
        );
        result = { state: "ROLLED_BACK", active: baseline };
      } catch {
        // Reservation remains durable and execution remains closed. The local
        // recovery procedure must reconcile this pending transaction.
        throw new Error("WINDOWS_UPDATE_RECOVERY_REQUIRED");
      }
    }
    const recorded = await adapter.recordOutcome(plan, result, pairIdentity);
    requireEvidence(
      releaseMatches(recorded, result.active) &&
        scopeMatches(recorded, baseline) &&
        recorded.manifestSha256 === plan.manifestSha256 &&
        recorded.archiveSha256 === plan.archiveSha256 &&
        recorded.archiveBytes === plan.archiveBytes &&
        recorded.durable === true &&
        recorded.protected === true &&
        recorded.pending === false &&
        recorded.highestAcceptedSequence === plan.sequence &&
        recorded.state === result.state &&
        (!nativePairRequired ||
          (recorded.nativePairManifestSha256 === nativePairSha &&
            recorded.nativePairCandidateName ===
              stage.nativePairCandidateName &&
            recorded.nativeRuntimeCandidateName ===
              stage.nativeRuntimeCandidateName)),
      "WINDOWS_UPDATE_OUTCOME_UNVERIFIED",
    );
    // A durable terminal row is not a fresh process/admission observation.
    // If finalization changed or invalidated the observed identity, leave
    // admission closed and preserve the recovery fence. Never retry or undo
    // the already consumed terminal write.
    const beforeResume = await adapter.readHealth();
    requireEvidence(
      healthy(beforeResume, result.active, baseline) &&
        admissionHeld(beforeResume, baseline) &&
        (result.state === "ROLLED_BACK" ||
          candidateArtifactMatches(beforeResume, plan, pairIdentity)),
      "WINDOWS_UPDATE_PRE_RESUME_HEALTH_UNVERIFIED",
    );
    const resumed = await adapter.resumeJobs();
    requireEvidence(
      resumed?.admissionOpen === true &&
        resumed.admissionClosed === false &&
        scopeMatches(resumed, baseline) &&
        releaseMatches(resumed, result.active),
      "WINDOWS_UPDATE_JOB_RESUME_UNVERIFIED",
    );
    // A resume acknowledgement alone does not attest the running release.
    // Re-observe the authenticated process after opening the execution gate.
    const finalHealth = await adapter.readHealth();
    requireEvidence(
      healthy(finalHealth, result.active, baseline) &&
        finalHealth.admissionOpen === true &&
        finalHealth.admissionClosed === false &&
        (result.state === "ROLLED_BACK" ||
          candidateArtifactMatches(finalHealth, plan, pairIdentity)),
      "WINDOWS_UPDATE_RESUMED_HEALTH_UNVERIFIED",
    );
    return {
      state: result.state,
      sequence: result.active.sequence,
      revision: result.active.revision,
      highestAcceptedSequence: plan.sequence,
      healthyActivationVerified: result.state === "ACTIVATED",
      rollbackHealthVerified: result.state === "ROLLED_BACK",
      nativePairActivationVerified:
        nativePairRequired && result.state === "ACTIVATED",
    };
  });
}
