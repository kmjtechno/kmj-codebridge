import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWindowsDrainRequest } from "../src/windows-local-drain-request.js";
import { releaseWindowsDrainAfterOutcome } from "../src/windows-local-drain-release.js";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";
import {
  appendWindowsUpdateJournalFile,
  readWindowsUpdateJournalFile,
} from "../src/windows-update-journal-storage.js";

function fixture(t, outcome = "ACTIVATED", nativePair = false) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-drain-release-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baseline = parseWindowsUpdateJournal({
    schema: 1,
    state: "READY",
    device: "studio",
    project: "calibration",
    active: { sequence: 42, revision: "a".repeat(40) },
    highestAcceptedSequence: 42,
  });
  const candidate = {
    sequence: 43,
    revision: "b".repeat(40),
    archiveSha256: "c".repeat(64),
    manifestSha256: "d".repeat(64),
    archiveBytes: 2048,
    ...(nativePair
      ? {
          nativePairManifestSha256: "f".repeat(64),
          nativePairCandidateName: `candidate-${"b".repeat(40)}-Abc123`,
          nativeRuntimeCandidateName: `candidate-${"b".repeat(40)}-Def456`,
        }
      : {}),
  };
  const file = path.join(root, "update-journal.jsonl");
  fs.writeFileSync(file, JSON.stringify(baseline) + "\n", { flag: "wx" });
  const first = readWindowsUpdateJournalFile(root);
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  let snapshot = appendWindowsUpdateJournalFile(root, first.sha256, pending);
  if (outcome !== "PENDING") {
    const terminal = finishWindowsUpdateJournal(pending, {
      state: outcome,
      active: outcome === "ACTIVATED" ? candidate : baseline.active,
      device: baseline.device,
      project: baseline.project,
    });
    snapshot = appendWindowsUpdateJournalFile(root, snapshot.sha256, terminal);
  }
  const { request } = createWindowsDrainRequest(root);
  const receipt = {
    schema: 1,
    token: request.token,
    pid: 1234,
    agentOwner: "12345678-1234-1234-1234-123456789abc",
    cooperativeIdle: true,
    nativeActivationVerified: false,
  };
  const requestPath = path.join(root, "windows-update-drain.json");
  const receiptPath = path.join(root, "windows-update-drained.json");
  fs.writeFileSync(receiptPath, JSON.stringify(receipt) + "\n");
  const native = {
    processIdentityVerified: true,
    freshObservationVerified: true,
    protectedControlFilesVerified: true,
    agentLockVerified: true,
    protectedJournalVerified: true,
    durableJournalVerified: true,
    journalSnapshotSha256: snapshot.sha256,
    authenticated: true,
    catalogVerified: true,
    activeRuntimeIdentityVerified: true,
    device: baseline.device,
    project: baseline.project,
    ...snapshot.row.active,
    admissionClosed: true,
    admissionOpen: false,
    activeJobs: 0,
    queuedJobs: 0,
    ...(nativePair
      ? {
          nativeSupervisorProcessIdentityVerified: true,
          nativeRuntimeProcessIdentityVerified: true,
          nativeOwnerControlFileIdentityVerified: true,
        }
      : {}),
    pid: receipt.pid,
    agentOwner: receipt.agentOwner,
  };
  const options = {
    stateDir: root,
    journalRoot: root,
    expectedJournalSha256: snapshot.sha256,
    consumedSequence: 43,
    request,
    receipt,
    readNativeEvidence: () => native,
  };
  return { options, native, requestPath, receiptPath, file };
}

test("terminal outcome permits exact local marker release, not restart", async (t) => {
  for (const outcome of ["ACTIVATED", "ROLLED_BACK"]) {
    const { options, requestPath, receiptPath, file } = fixture(t, outcome);
    const before = fs.readFileSync(file);
    const result = await releaseWindowsDrainAfterOutcome(options);
    assert.equal(result.state, "DRAIN_MARKER_REMOVED");
    assert.equal(result.admissionOpenVerified, false);
    assert.equal(result.restartAuthorized, false);
    assert.equal(fs.existsSync(requestPath), false);
    assert.equal(fs.existsSync(receiptPath), true);
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test("pending journal never releases admission", async (t) => {
  const { options, requestPath } = fixture(t, "PENDING");
  await assert.rejects(
    releaseWindowsDrainAfterOutcome(options),
    /WINDOWS_DRAIN_RESUME_UNVERIFIED/,
  );
  assert.equal(fs.existsSync(requestPath), true);
});

test("unsafe or stale native evidence preserves the request", async (t) => {
  const { options, native, requestPath } = fixture(t);
  for (const patch of [
    { durableJournalVerified: false },
    { protectedJournalVerified: false },
    { journalSnapshotSha256: "e".repeat(64) },
    { activeRuntimeIdentityVerified: false },
    { sequence: 42 },
    { admissionOpen: undefined },
    { activeJobs: 1 },
    { queuedJobs: 1 },
    { queuedJobs: undefined },
    { pid: 4321 },
  ]) {
    await assert.rejects(
      releaseWindowsDrainAfterOutcome({
        ...options,
        readNativeEvidence: () => ({ ...native, ...patch }),
      }),
      /WINDOWS_DRAIN_RESUME_UNVERIFIED/,
    );
    assert.equal(fs.existsSync(requestPath), true);
  }
});

test("native activation requires both process identities and control file", async (t) => {
  const { options, native, requestPath } = fixture(t, "ACTIVATED", true);
  for (const patch of [
    { nativePairManifestSha256: "e".repeat(64) },
    { nativeSupervisorProcessIdentityVerified: false },
    { nativeRuntimeProcessIdentityVerified: false },
    { nativeOwnerControlFileIdentityVerified: false },
  ]) {
    await assert.rejects(
      releaseWindowsDrainAfterOutcome({
        ...options,
        readNativeEvidence: () => ({ ...native, ...patch }),
      }),
      /WINDOWS_DRAIN_RESUME_UNVERIFIED/,
    );
    assert.equal(fs.existsSync(requestPath), true);
  }
  const result = await releaseWindowsDrainAfterOutcome(options);
  assert.equal(result.state, "DRAIN_MARKER_REMOVED");
  assert.equal(fs.existsSync(requestPath), false);
});

test("a marker changed during native readback cannot be removed", async (t) => {
  const { options, native, requestPath } = fixture(t);
  await assert.rejects(
    releaseWindowsDrainAfterOutcome({
      ...options,
      readNativeEvidence: () => {
        fs.writeFileSync(requestPath, "{}\n");
        return native;
      },
    }),
    /WINDOWS_DRAIN_RESUME_UNVERIFIED/,
  );
  assert.equal(fs.readFileSync(requestPath, "utf8"), "{}\n");
});
