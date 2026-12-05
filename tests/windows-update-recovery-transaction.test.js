import test from "node:test";
import assert from "node:assert/strict";
import { reconcileWindowsPendingUpdate } from "../src/windows-update-recovery-transaction.js";

const row = {
  schema: 1,
  device: "p520",
  project: "codebridge",
  state: "PENDING",
  active: { sequence: 54, revision: "a".repeat(40) },
  highestAcceptedSequence: 55,
  candidate: {
    sequence: 55,
    revision: "b".repeat(40),
    archiveSha256: "c".repeat(64),
    manifestSha256: "d".repeat(64),
    archiveBytes: 4096,
  },
};

const nativePairCandidateName = `candidate-${row.candidate.revision}-A1b2C3`;
const nativeRuntimeCandidateName = `candidate-${row.candidate.revision}-B2c3D4`;

function fixture(activated, overrides = {}) {
  const calls = [];
  const active = activated ? row.candidate : row.active;
  const scope = { device: row.device, project: row.project };
  let open = false;
  const adapter = {
    withExclusiveRecoveryLock: async (run) => run(),
    readProtectedRecoveryJournal: async () => ({
      row,
      protected: true,
      durable: true,
      sha256: "e".repeat(64),
    }),
    readHealth: async () => ({
      ...active,
      ...scope,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      signedArtifactIdentityVerified: true,
      admissionClosed: !open,
      admissionOpen: open,
      activeJobs: 0,
      queuedJobs: 0,
    }),
    finishPendingRecovery: async (digest, outcome) => {
      assert.equal(digest, "e".repeat(64));
      return {
        ...row.candidate,
        ...outcome.active,
        ...scope,
        state: outcome.state,
        pending: false,
        protected: true,
        durable: true,
        highestAcceptedSequence: row.highestAcceptedSequence,
      };
    },
    resumeJobs: async () => {
      open = true;
      return {
        ...active,
        ...scope,
        admissionOpen: true,
        admissionClosed: false,
      };
    },
    ...overrides,
  };
  for (const key of Object.keys(adapter)) {
    const original = adapter[key];
    adapter[key] = async (...args) => {
      calls.push(key);
      return original(...args);
    };
  }
  return { adapter, calls };
}

for (const activated of [true, false]) {
  test("reconcile existing pending observation: " + activated, async () => {
    const { adapter, calls } = fixture(activated);
    const result = await reconcileWindowsPendingUpdate(adapter);
    assert.equal(result.state, activated ? "ACTIVATED" : "ROLLED_BACK");
    assert.equal(result.highestAcceptedSequence, 55);
    assert.equal(result.activationAttempted, false);
    assert.equal(result.restartAttempted, false);
    assert.deepEqual(calls, [
      "withExclusiveRecoveryLock",
      "readProtectedRecoveryJournal",
      "readHealth",
      "finishPendingRecovery",
      "readHealth",
      "resumeJobs",
      "readHealth",
    ]);
  });
}

test("unverified runtime never finishes or resumes pending recovery", async () => {
  const { adapter, calls } = fixture(true, {
    readHealth: async () => ({ ...row.candidate, authenticated: false }),
  });
  await assert.rejects(reconcileWindowsPendingUpdate(adapter));
  assert.equal(calls.includes("finishPendingRecovery"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("unverified durable finalization never reopens admission", async () => {
  const { adapter, calls } = fixture(true, {
    finishPendingRecovery: async () => ({ durable: false }),
  });
  await assert.rejects(reconcileWindowsPendingUpdate(adapter));
  assert.equal(calls.includes("resumeJobs"), false);
});

test("changed live process after journal finalization cannot reopen admission", async () => {
  const { adapter, calls } = fixture(true);
  const original = adapter.readHealth;
  let reads = 0;
  adapter.readHealth = async () => ({
    ...(await original()),
    ...(++reads === 2 ? { revision: row.active.revision } : {}),
  });
  await assert.rejects(reconcileWindowsPendingUpdate(adapter));
  assert.equal(calls.includes("resumeJobs"), false);
});

test("post-resume health mismatch cannot claim recovered", async () => {
  const { adapter } = fixture(true);
  const original = adapter.readHealth;
  let reads = 0;
  adapter.readHealth = async () => ({
    ...(await original()),
    ...(++reads === 3 ? { manifestSha256: "f".repeat(64) } : {}),
  });
  await assert.rejects(reconcileWindowsPendingUpdate(adapter));
});

test("native V2 pending recovery refuses runtime-only health", async () => {
  const { adapter, calls } = fixture(true);
  const journal = adapter.readProtectedRecoveryJournal;
  adapter.readProtectedRecoveryJournal = async () => ({
    ...(await journal()),
    row: {
      ...row,
      candidate: {
        ...row.candidate,
        nativePairManifestSha256: "f".repeat(64),
        nativePairCandidateName,
        nativeRuntimeCandidateName,
      },
    },
  });
  await assert.rejects(
    reconcileWindowsPendingUpdate(adapter),
    /WINDOWS_PENDING_RECOVERY_UNVERIFIED/,
  );
  assert.equal(calls.includes("finishPendingRecovery"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("native V2 pending recovery requires exact pair identity after reconnect", async () => {
  const { adapter } = fixture(true);
  const journal = adapter.readProtectedRecoveryJournal;
  const health = adapter.readHealth;
  const finished = adapter.finishPendingRecovery;
  let reads = 0;
  const nativePairManifestSha256 = "f".repeat(64);
  adapter.readProtectedRecoveryJournal = async () => ({
    ...(await journal()),
    row: {
      ...row,
      candidate: {
        ...row.candidate,
        nativePairManifestSha256,
        nativePairCandidateName,
        nativeRuntimeCandidateName,
      },
    },
  });
  adapter.readHealth = async () => {
    const received = await health();
    reads++;
    return {
      ...received,
      nativePairManifestSha256:
        reads === 3 ? "e".repeat(64) : nativePairManifestSha256,
      nativePairCandidateName,
      nativeRuntimeCandidateName,
      nativeSupervisorProcessIdentityVerified: true,
      nativeRuntimeProcessIdentityVerified: true,
      nativeOwnerControlFileIdentityVerified: true,
    };
  };
  adapter.finishPendingRecovery = async (...args) => ({
    ...(await finished(...args)),
    nativePairManifestSha256,
    nativePairCandidateName,
    nativeRuntimeCandidateName,
  });
  await assert.rejects(
    reconcileWindowsPendingUpdate(adapter),
    /WINDOWS_PENDING_RECOVERY_UNVERIFIED/,
  );
});

test("native V2 recovery of real matching pair has explicit health proof", async () => {
  const { adapter } = fixture(true);
  const journal = adapter.readProtectedRecoveryJournal;
  const health = adapter.readHealth;
  const finished = adapter.finishPendingRecovery;
  const nativePairManifestSha256 = "f".repeat(64);
  adapter.readProtectedRecoveryJournal = async () => ({
    ...(await journal()),
    row: {
      ...row,
      candidate: {
        ...row.candidate,
        nativePairManifestSha256,
        nativePairCandidateName,
        nativeRuntimeCandidateName,
      },
    },
  });
  adapter.readHealth = async () => ({
    ...(await health()),
    nativePairManifestSha256,
    nativePairCandidateName,
    nativeRuntimeCandidateName,
    nativeSupervisorProcessIdentityVerified: true,
    nativeRuntimeProcessIdentityVerified: true,
    nativeOwnerControlFileIdentityVerified: true,
  });
  adapter.finishPendingRecovery = async (...args) => ({
    ...(await finished(...args)),
    nativePairManifestSha256,
    nativePairCandidateName,
    nativeRuntimeCandidateName,
  });
  const result = await reconcileWindowsPendingUpdate(adapter);
  assert.equal(result.state, "ACTIVATED");
  assert.equal(result.recoveryHealthVerified, true);
});

test("signed previous pair drift after rollback resume fails closed", async () => {
  const { adapter, calls } = fixture(false);
  const journal = adapter.readProtectedRecoveryJournal;
  const health = adapter.readHealth;
  let observations = 0;
  adapter.readProtectedRecoveryJournal = async () => ({
    ...(await journal()),
    row: {
      ...row,
      active: {
        ...row.active,
        nativePairManifestSha256: "f".repeat(64),
      },
      candidate: {
        ...row.candidate,
        nativePairManifestSha256: "1".repeat(64),
        nativePairCandidateName,
        nativeRuntimeCandidateName,
      },
    },
  });
  adapter.readHealth = async () => ({
    ...(await health()),
    nativePairManifestSha256:
      ++observations === 3 ? "e".repeat(64) : "f".repeat(64),
    nativeSupervisorProcessIdentityVerified: true,
    nativeRuntimeProcessIdentityVerified: true,
    nativeOwnerControlFileIdentityVerified: true,
  });
  // Finalization must attest the exact signed *candidate* pair independently
  // of the restored active pair. Otherwise the fixture is rejected before
  // resume and never exercises post-resume drift.
  const finish = adapter.finishPendingRecovery;
  adapter.finishPendingRecovery = async (...args) => ({
    ...(await finish(...args)),
    nativePairManifestSha256: "1".repeat(64),
    nativePairCandidateName,
    nativeRuntimeCandidateName,
  });
  await assert.rejects(
    reconcileWindowsPendingUpdate(adapter),
    /WINDOWS_PENDING_RECOVERY_UNVERIFIED/,
  );
  assert.equal(calls.includes("resumeJobs"), true);
});
