import test from "node:test";
import assert from "node:assert/strict";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";

const baseline = {
  schema: 1,
  state: "READY",
  device: "studio",
  project: "calibration",
  active: { sequence: 42, revision: "a".repeat(40) },
  highestAcceptedSequence: 42,
};
const candidate = {
  sequence: 43,
  revision: "b".repeat(40),
  archiveSha256: "c".repeat(64),
  manifestSha256: "d".repeat(64),
  archiveBytes: 2048,
};
const outcome = {
  device: baseline.device,
  project: baseline.project,
  state: "ACTIVATED",
  active: candidate,
};

test("journal reserves exact signed identity before changing active runtime", () => {
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  assert.equal(pending.state, "PENDING");
  assert.equal(pending.highestAcceptedSequence, 43);
  assert.deepEqual(pending.active, baseline.active);
  assert.deepEqual(pending.candidate, candidate);
  const result = finishWindowsUpdateJournal(pending, outcome);
  assert.equal(result.state, "READY");
  assert.deepEqual(result.active, {
    sequence: 43,
    revision: candidate.revision,
  });
  assert.equal(result.highestAcceptedSequence, 43);
  assert.equal("candidate" in result, false);
});

test("rollback retains consumed sequence and signed candidate identity", () => {
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  const result = finishWindowsUpdateJournal(pending, {
    ...outcome,
    state: "ROLLED_BACK",
    active: baseline.active,
  });
  assert.equal(result.state, "ROLLED_BACK");
  assert.equal(result.highestAcceptedSequence, 43);
  assert.deepEqual(result.active, baseline.active);
  assert.deepEqual(result.candidate, candidate);
  for (const value of [pending, result]) {
    assert.throws(
      () => reserveWindowsUpdateJournal(value, candidate),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
});

test("journal rejects ambiguous state and invalid scope or watermark", () => {
  for (const value of [
    { ...baseline, highestAcceptedSequence: 43 },
    { ...baseline, device: "../other" },
    { ...baseline, state: "PENDING" },
    { ...baseline, durable: true },
    { ...baseline, schema: 2 },
  ]) {
    assert.throws(
      () => parseWindowsUpdateJournal(value),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
  for (const next of [
    { ...candidate, sequence: 42 },
    { ...candidate, revision: baseline.active.revision },
    { ...candidate, manifestSha256: "" },
  ]) {
    assert.throws(
      () => reserveWindowsUpdateJournal(baseline, next),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
});

test("completion refuses wrong runtime or project and duplicate outcomes", () => {
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  for (const value of [
    { ...outcome, active: baseline.active },
    { ...outcome, device: "other" },
    { ...outcome, project: "other" },
    { ...outcome, state: "ROLLED_BACK" },
  ]) {
    assert.throws(
      () => finishWindowsUpdateJournal(pending, value),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
  assert.throws(
    () => finishWindowsUpdateJournal(baseline, outcome),
    /WINDOWS_UPDATE_JOURNAL_INVALID/,
  );
});

test("native signed pair digest is durable across PENDING and rollback", () => {
  const native = {
    ...candidate,
    nativePairManifestSha256: "f".repeat(64),
    nativePairCandidateName: `candidate-${candidate.revision}-A1b2C3`,
    nativeRuntimeCandidateName: `candidate-${candidate.revision}-B2c3D4`,
  };
  const pending = reserveWindowsUpdateJournal(baseline, native);
  assert.equal(pending.candidate.nativePairManifestSha256, "f".repeat(64));
  assert.equal(
    pending.candidate.nativePairCandidateName,
    native.nativePairCandidateName,
  );
  assert.equal(
    pending.candidate.nativeRuntimeCandidateName,
    native.nativeRuntimeCandidateName,
  );
  const failed = finishWindowsUpdateJournal(pending, {
    ...outcome,
    state: "ROLLED_BACK",
    active: baseline.active,
  });
  assert.equal(failed.candidate.nativePairManifestSha256, "f".repeat(64));
  assert.equal(failed.highestAcceptedSequence, native.sequence);
  assert.throws(() => reserveWindowsUpdateJournal(failed, native));
  const success = finishWindowsUpdateJournal(pending, outcome);
  assert.equal(success.state, "READY");
  assert.equal(success.highestAcceptedSequence, native.sequence);
  assert.equal(success.active.nativePairManifestSha256, "f".repeat(64));
  assert.throws(
    () =>
      reserveWindowsUpdateJournal(success, {
        ...candidate,
        sequence: native.sequence + 1,
        revision: "e".repeat(40),
      }),
    /WINDOWS_UPDATE_JOURNAL_INVALID/,
  );
  const nextRevision = "e".repeat(40);
  const next = reserveWindowsUpdateJournal(success, {
    ...native,
    sequence: native.sequence + 1,
    revision: nextRevision,
    nativePairManifestSha256: "1".repeat(64),
    nativePairCandidateName: `candidate-${nextRevision}-A1b2C3`,
    nativeRuntimeCandidateName: `candidate-${nextRevision}-B2c3D4`,
  });
  assert.equal(next.active.nativePairManifestSha256, "f".repeat(64));
});

test("malformed native signed pair digest cannot reserve a release", () => {
  for (const nativePairManifestSha256 of ["", "f".repeat(63), "F".repeat(64)]) {
    assert.throws(
      () =>
        reserveWindowsUpdateJournal(baseline, {
          ...candidate,
          nativePairManifestSha256,
        }),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
});

test("native stage name must bind the signed pair and exact revision", () => {
  const validName = `candidate-${candidate.revision}-A1b2C3`;
  const runtimeName = `candidate-${candidate.revision}-B2c3D4`;
  for (const nativePairCandidateName of [
    "../" + validName,
    validName + "/other",
    "candidate-" + "e".repeat(40) + "-A1b2C3",
    validName.slice(0, -1),
    validName + " ",
  ]) {
    assert.throws(
      () =>
        reserveWindowsUpdateJournal(baseline, {
          ...candidate,
          nativePairManifestSha256: "f".repeat(64),
          nativePairCandidateName,
          nativeRuntimeCandidateName: runtimeName,
        }),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
  for (const incomplete of [
    { nativePairManifestSha256: "f".repeat(64) },
    { nativePairCandidateName: validName },
    { nativeRuntimeCandidateName: runtimeName },
    {
      nativePairManifestSha256: "f".repeat(64),
      nativePairCandidateName: validName,
    },
    {
      nativePairManifestSha256: "f".repeat(64),
      nativePairCandidateName: validName,
      nativeRuntimeCandidateName: validName,
    },
    {
      nativePairManifestSha256: "f".repeat(64),
      nativePairCandidateName: validName,
      nativeRuntimeCandidateName: `candidate-${candidate.revision}-a1B2c3`,
    },
  ]) {
    assert.throws(
      () =>
        reserveWindowsUpdateJournal(baseline, { ...candidate, ...incomplete }),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
});
