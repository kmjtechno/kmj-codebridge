import test from "node:test";
import assert from "node:assert/strict";
import { classifyWindowsUpdateRecovery } from "../src/windows-update-recovery.js";
import {
  finishWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";

const baseline = {
  schema: 1,
  state: "READY",
  device: "studio",
  project: "calibration",
  active: { sequence: 47, revision: "a".repeat(40) },
  highestAcceptedSequence: 47,
};
const candidate = {
  sequence: 48,
  revision: "b".repeat(40),
  archiveSha256: "c".repeat(64),
  manifestSha256: "d".repeat(64),
  archiveBytes: 4096,
};
const pending = reserveWindowsUpdateJournal(baseline, candidate);
const health = {
  ...candidate,
  device: baseline.device,
  project: baseline.project,
  authenticated: true,
  processIdentityVerified: true,
  catalogVerified: true,
  freshObservationVerified: true,
  signedArtifactIdentityVerified: true,
  admissionClosed: true,
  admissionOpen: false,
  activeJobs: 0,
  queuedJobs: 0,
};

function assertObservation(row, evidence, state) {
  const receipt = classifyWindowsUpdateRecovery(row, evidence);
  assert.equal(receipt.state, state);
  assert.equal(receipt.highestAcceptedSequence, row.highestAcceptedSequence);
  for (const key of [
    "activationAttempted",
    "journalWritten",
    "jobsResumed",
    "lockCleared",
    "recoveryAuthorized",
  ])
    assert.equal(receipt[key], false);
}

test("pending recovery distinguishes previous, candidate and unknown runtimes", () => {
  assertObservation(
    pending,
    { ...health, ...baseline.active },
    "PENDING_PREVIOUS_RUNTIME_OBSERVED",
  );
  assertObservation(pending, health, "PENDING_CANDIDATE_HEALTH_OBSERVED");
  assertObservation(
    pending,
    { ...health, revision: "e".repeat(40) },
    "PENDING_UNKNOWN_RUNTIME",
  );
});

test("candidate recovery requires exact signed artifact and closed admission", () => {
  for (const patch of [
    { manifestSha256: "e".repeat(64) },
    { archiveSha256: "e".repeat(64) },
    { archiveBytes: 1 },
    { signedArtifactIdentityVerified: false },
  ])
    assertObservation(
      pending,
      { ...health, ...patch },
      "PENDING_CANDIDATE_IDENTITY_UNVERIFIED",
    );
  for (const patch of [
    { admissionClosed: false },
    { admissionOpen: true },
    { admissionOpen: undefined },
    { admissionOpen: null },
    { admissionOpen: 0 },
    { activeJobs: 1 },
    { activeJobs: undefined },
    { queuedJobs: 1 },
    { queuedJobs: undefined },
    { queuedJobs: null },
    { queuedJobs: -1 },
    { queuedJobs: 0.5 },
    { queuedJobs: "0" },
  ])
    assertObservation(
      pending,
      { ...health, ...patch },
      "PENDING_ADMISSION_UNVERIFIED",
    );
});

test("stale or uncorrelated process evidence cannot classify recovery", () => {
  for (const patch of [
    { freshObservationVerified: false },
    { authenticated: false },
    { processIdentityVerified: false },
    { catalogVerified: false },
    { device: "other" },
    { project: "other" },
  ])
    assertObservation(
      pending,
      { ...health, ...patch },
      "LIVE_HEALTH_UNVERIFIED",
    );
});

test("rollback observation keeps the consumed sequence and never grants replay", () => {
  const rolledBack = finishWindowsUpdateJournal(pending, {
    state: "ROLLED_BACK",
    active: baseline.active,
    device: baseline.device,
    project: baseline.project,
  });
  assertObservation(
    rolledBack,
    { ...health, ...baseline.active },
    "ROLLBACK_HEALTH_OBSERVED",
  );
  assertObservation(rolledBack, health, "ACTIVE_RUNTIME_MISMATCH");
  assertObservation(
    baseline,
    { ...health, ...baseline.active },
    "READY_HEALTH_OBSERVED",
  );
});

test("accepted native V2 READY requires matching live supervisor pair", () => {
  const native = {
    ...candidate,
    nativePairManifestSha256: "f".repeat(64),
    nativePairCandidateName: `candidate-${candidate.revision}-A1b2C3`,
    nativeRuntimeCandidateName: `candidate-${candidate.revision}-B2c3D4`,
  };
  const journal = finishWindowsUpdateJournal(
    reserveWindowsUpdateJournal(baseline, native),
    {
      state: "ACTIVATED",
      active: native,
      device: baseline.device,
      project: baseline.project,
    },
  );
  assert.equal(journal.active.nativePairManifestSha256, "f".repeat(64));
  const ready = {
    ...health,
    nativePairManifestSha256: "f".repeat(64),
    nativePairCandidateName: `candidate-${candidate.revision}-A1b2C3`,
    nativeRuntimeCandidateName: `candidate-${candidate.revision}-B2c3D4`,
    nativeSupervisorProcessIdentityVerified: true,
    nativeRuntimeProcessIdentityVerified: true,
    nativeOwnerControlFileIdentityVerified: true,
  };
  assertObservation(journal, ready, "READY_HEALTH_OBSERVED");
  for (const drift of [
    { nativePairManifestSha256: "e".repeat(64) },
    { nativeSupervisorProcessIdentityVerified: false },
    { nativeRuntimeProcessIdentityVerified: undefined },
    { nativeOwnerControlFileIdentityVerified: false },
  ])
    assertObservation(
      journal,
      { ...ready, ...drift },
      "ACTIVE_NATIVE_PAIR_IDENTITY_UNVERIFIED",
    );
});

test("PENDING previous signed pair refuses mismatch despite correct revision", () => {
  const signedBaseline = {
    ...baseline,
    active: { ...baseline.active, nativePairManifestSha256: "f".repeat(64) },
  };
  const signedPending = reserveWindowsUpdateJournal(signedBaseline, {
    ...candidate,
    nativePairManifestSha256: "e".repeat(64),
    nativePairCandidateName: `candidate-${candidate.revision}-A1b2C3`,
    nativeRuntimeCandidateName: `candidate-${candidate.revision}-B2c3D4`,
  });
  const previous = {
    ...health,
    ...signedBaseline.active,
    nativeSupervisorProcessIdentityVerified: true,
    nativeRuntimeProcessIdentityVerified: true,
    nativeOwnerControlFileIdentityVerified: true,
  };
  assertObservation(
    signedPending,
    previous,
    "PENDING_PREVIOUS_RUNTIME_OBSERVED",
  );
  assertObservation(
    signedPending,
    { ...previous, nativeRuntimeProcessIdentityVerified: false },
    "ACTIVE_NATIVE_PAIR_IDENTITY_UNVERIFIED",
  );
});
