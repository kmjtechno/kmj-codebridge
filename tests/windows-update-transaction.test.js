import test from "node:test";
import assert from "node:assert/strict";
import { runWindowsUpdateTransaction } from "../src/windows-update-transaction.js";

const baseline = {
  protected: true,
  pending: false,
  device: "studio",
  project: "calibration",
  sequence: 42,
  highestAcceptedSequence: 42,
  revision: "a".repeat(40),
};
const plan = {
  state: "NEW_SIGNED_RELEASE_CANDIDATE",
  sequence: 43,
  revision: "b".repeat(40),
  runningRevision: baseline.revision,
  archiveSha256: "c".repeat(64),
  manifestSha256: "d".repeat(64),
  archiveBytes: 2048,
};

function drainEvidence() {
  const token = "12345678-1234-1234-1234-123456789abc";
  const agentOwner = "23456789-1234-1234-1234-123456789abc";
  const pid = 1234;
  return {
    drainRequest: { schema: 1, phase: "drain", token },
    drainReceipt: {
      schema: 1,
      token,
      pid,
      agentOwner,
      cooperativeIdle: true,
      nativeActivationVerified: false,
    },
    nativeEvidence: {
      processIdentityVerified: true,
      freshObservationVerified: true,
      protectedControlFilesVerified: true,
      agentLockVerified: true,
      pid,
      agentOwner,
    },
  };
}

function fixture(overrides = {}, { initialIdle = false } = {}) {
  const calls = [];
  let active = baseline;
  let admissionClosed = false;
  const adapter = {
    withExclusiveLock: async (run) => run(),
    readProtectedBaseline: async () => baseline,
    readHealth: async () => ({
      ...active,
      device: baseline.device,
      project: baseline.project,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      signedArtifactIdentityVerified: true,
      admissionClosed,
      admissionOpen: !admissionClosed,
      activeJobs: 0,
      queuedJobs: 0,
    }),
    inspectSignedFeed: async () => plan,
    prepareVerifiedCandidate: async () => ({
      ...plan,
      archiveVerified: true,
      postInstallSourceVerified: true,
      dependencyInventoryVerified: true,
      dependencyContentVerified: true,
      runtimePreflightVerified: true,
      protectedStageVerified: true,
    }),
    drainJobs: async () => {
      admissionClosed = true;
      return {
        ...drainEvidence(),
        ...active,
        device: baseline.device,
        project: baseline.project,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      };
    },
    reserveSequence: async () => ({
      ...plan,
      device: baseline.device,
      project: baseline.project,
      durable: true,
      protected: true,
      pending: true,
    }),
    activatePreparedCandidate: async () => {
      active = plan;
    },
    restoreKnownGood: async () => {
      active = baseline;
    },
    recordOutcome: async (candidate, outcome) => ({
      ...outcome.active,
      device: baseline.device,
      project: baseline.project,
      manifestSha256: candidate.manifestSha256,
      archiveSha256: candidate.archiveSha256,
      archiveBytes: candidate.archiveBytes,
      state: outcome.state,
      durable: true,
      protected: true,
      pending: false,
      highestAcceptedSequence: candidate.sequence,
    }),
    resumeJobs: async () => {
      admissionClosed = false;
      return {
        ...active,
        device: baseline.device,
        project: baseline.project,
        admissionOpen: true,
        admissionClosed: false,
      };
    },
    ...overrides,
  };
  for (const key of Object.keys(adapter)) {
    const fn = adapter[key];
    adapter[key] = async (...args) => {
      calls.push(key);
      const result = await fn(...args);
      if (
        initialIdle &&
        key === "readHealth" &&
        calls.filter((name) => name === "readHealth").length === 1
      )
        return {
          ...result,
          admissionOpen: true,
          admissionClosed: false,
          activeJobs: 0,
          queuedJobs: 0,
        };
      return result;
    };
  }
  return { adapter, calls };
}

test("activation requires drain, durable reservation and exact health", async () => {
  const { adapter, calls } = fixture();
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "ACTIVATED");
  assert.equal(result.healthyActivationVerified, true);
  assert.deepEqual(calls, [
    "withExclusiveLock",
    "readProtectedBaseline",
    "readHealth",
    "inspectSignedFeed",
    "prepareVerifiedCandidate",
    "drainJobs",
    "readHealth",
    "reserveSequence",
    "activatePreparedCandidate",
    "readHealth",
    "recordOutcome",
    "readHealth",
    "resumeJobs",
    "readHealth",
  ]);
});

test("queued calibration work prevents signed feed staging", async () => {
  const { adapter, calls } = fixture({
    readHealth: async () => ({
      ...baseline,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      admissionOpen: true,
      admissionClosed: false,
      activeJobs: 0,
      queuedJobs: 1,
    }),
  });
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "DEFERRED_QUEUED_JOBS");
  assert.equal(result.activationAttempted, false);
  assert.equal(calls.includes("inspectSignedFeed"), false);
  assert.equal(calls.includes("reserveSequence"), false);
});

test("queued work appearing after drain blocks reservation", async () => {
  let reads = 0;
  const { adapter, calls } = fixture({
    readHealth: async () => {
      const first = ++reads === 1;
      return {
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionOpen: first,
        admissionClosed: !first,
        activeJobs: 0,
        queuedJobs: first ? 0 : 1,
      };
    },
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("reserveSequence"), false);
});

test("running jobs prevent reservation and activation", async () => {
  const { adapter, calls } = fixture({
    drainJobs: async () => ({ admissionClosed: true, activeJobs: 1 }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_JOBS_NOT_DRAINED/,
  );
  assert.equal(calls.includes("reserveSequence"), false);
});

test("unverified durable reservation cannot trigger activation", async () => {
  const { adapter, calls } = fixture({
    reserveSequence: async () => ({ ...plan, durable: false }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RESERVATION_UNVERIFIED/,
  );
  assert.equal(calls.includes("activatePreparedCandidate"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("failed activation rolls back but preserves sequence watermark", async () => {
  const { adapter, calls } = fixture({
    activatePreparedCandidate: async () => {
      throw new Error("fixture failure");
    },
  });
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "ROLLED_BACK");
  assert.equal(result.rollbackHealthVerified, true);
  assert.equal(result.highestAcceptedSequence, 43);
  assert.equal(result.revision, baseline.revision);
  assert.equal(calls.includes("resumeJobs"), true);
});

test("rollback failure retains reservation and closed execution gate", async () => {
  const { adapter, calls } = fixture({
    activatePreparedCandidate: async () => {},
    restoreKnownGood: async () => {
      throw new Error("fixture failure");
    },
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("ambiguous final write never resumes jobs or retries activation", async () => {
  const { adapter, calls } = fixture({
    recordOutcome: async () => ({ durable: false }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_OUTCOME_UNVERIFIED/,
  );
  assert.equal(calls.includes("resumeJobs"), false);
  assert.equal(calls.includes("restoreKnownGood"), false);
});

test("a pending baseline cannot be overwritten by a new update", async () => {
  const { adapter, calls } = fixture({
    readProtectedBaseline: async () => ({ ...baseline, pending: true }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_BASELINE_UNVERIFIED/,
  );
  assert.equal(calls.includes("inspectSignedFeed"), false);
});

test("a rolled-back baseline cannot replay the reserved sequence", async () => {
  const { adapter, calls } = fixture({
    readProtectedBaseline: async () => ({
      ...baseline,
      highestAcceptedSequence: 43,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_BASELINE_UNVERIFIED/,
  );
  assert.equal(calls.includes("inspectSignedFeed"), false);
});

test("missing signed manifest identity prevents staging", async () => {
  const { adapter, calls } = fixture({
    inspectSignedFeed: async () => ({ ...plan, manifestSha256: undefined }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_CANDIDATE_UNVERIFIED/,
  );
  assert.equal(calls.includes("prepareVerifiedCandidate"), false);
});

test("different manifest at staging prevents draining or reservation", async () => {
  const { adapter, calls } = fixture({
    prepareVerifiedCandidate: async () => ({
      ...plan,
      manifestSha256: "e".repeat(64),
      archiveVerified: true,
      postInstallSourceVerified: true,
      dependencyInventoryVerified: true,
      dependencyContentVerified: true,
      runtimePreflightVerified: true,
      protectedStageVerified: true,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_STAGE_UNVERIFIED/,
  );
  assert.equal(calls.includes("drainJobs"), false);
  assert.equal(calls.includes("reserveSequence"), false);
});

test("reservation must attest the same signed manifest and archive", async () => {
  for (const mismatch of [
    { manifestSha256: undefined },
    { manifestSha256: "e".repeat(64) },
    { archiveSha256: "e".repeat(64) },
    { archiveBytes: plan.archiveBytes + 1 },
  ]) {
    const { adapter, calls } = fixture({
      reserveSequence: async () => ({
        ...plan,
        device: baseline.device,
        project: baseline.project,
        ...mismatch,
        durable: true,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_RESERVATION_UNVERIFIED/,
    );
    assert.equal(calls.includes("activatePreparedCandidate"), false);
    assert.equal(calls.includes("resumeJobs"), false);
  }
});

test("stale baseline observation never admits a signed feed", async () => {
  const { adapter, calls } = fixture({
    readHealth: async () => ({
      ...baseline,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: false,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_BASELINE_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("inspectSignedFeed"), false);
});

test("missing content proof never drains or reserves an update", async () => {
  const { adapter, calls } = fixture({
    prepareVerifiedCandidate: async () => ({
      ...plan,
      archiveVerified: true,
      postInstallSourceVerified: true,
      dependencyInventoryVerified: true,
      dependencyContentVerified: false,
      runtimePreflightVerified: true,
      protectedStageVerified: true,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_STAGE_UNVERIFIED/,
  );
  assert.equal(calls.includes("drainJobs"), false);
});

test("health must still be fresh after draining and before reservation", async () => {
  let reads = 0;
  const { adapter, calls } = fixture(
    {
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: ++reads === 1,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("reserveSequence"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("candidate health must attest the exact signed artifact before success", async () => {
  let active = baseline;
  const { adapter, calls } = fixture({
    readHealth: async () => {
      const closed =
        calls.includes("drainJobs") && !calls.includes("resumeJobs");
      return {
        ...active,
        device: baseline.device,
        project: baseline.project,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        signedArtifactIdentityVerified: true,
        archiveSha256: "e".repeat(64),
        admissionClosed: closed,
        admissionOpen: !closed,
        activeJobs: 0,
        queuedJobs: 0,
      };
    },
    activatePreparedCandidate: async () => {
      active = plan;
    },
    restoreKnownGood: async () => {
      active = baseline;
    },
  });
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "ROLLED_BACK");
  assert.equal(result.highestAcceptedSequence, plan.sequence);
  assert.equal(calls.includes("restoreKnownGood"), true);
  assert.equal(calls.includes("resumeJobs"), true);
  assert.deepEqual(calls.slice(-3), ["readHealth", "resumeJobs", "readHealth"]);
});

test("stale rollback health preserves pending reservation and closed gate", async () => {
  let reads = 0;
  const { adapter, calls } = fixture(
    {
      activatePreparedCandidate: async () => {
        throw new Error("fixture failure");
      },
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: ++reads <= 3,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("cross-project, stale or ambiguous drain receipts cannot reserve a sequence", async () => {
  for (const mismatch of [
    { admissionOpen: undefined },
    { admissionOpen: null },
    { admissionOpen: 0 },
    { device: "other" },
    { project: "other" },
    { revision: plan.revision },
    { sequence: plan.sequence },
  ]) {
    const { adapter, calls } = fixture({
      drainJobs: async () => ({
        ...baseline,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
        ...mismatch,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_JOBS_NOT_DRAINED/,
    );
    assert.equal(calls.includes("reserveSequence"), false);
  }
});

test("cross-scope reservation never authorizes activation", async () => {
  const { adapter, calls } = fixture({
    reserveSequence: async () => ({
      ...plan,
      device: baseline.device,
      project: "other",
      durable: true,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RESERVATION_UNVERIFIED/,
  );
  assert.equal(calls.includes("activatePreparedCandidate"), false);
});

test("outcome must bind both scope and the consumed artifact", async () => {
  for (const mismatch of [
    { device: "other" },
    { project: "other" },
    { manifestSha256: "e".repeat(64) },
    { archiveSha256: "e".repeat(64) },
    { archiveBytes: 1 },
  ]) {
    const { adapter, calls } = fixture({
      recordOutcome: async () => ({
        ...plan,
        device: baseline.device,
        project: baseline.project,
        state: "ACTIVATED",
        durable: true,
        highestAcceptedSequence: plan.sequence,
        ...mismatch,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_OUTCOME_UNVERIFIED/,
    );
    assert.equal(calls.includes("resumeJobs"), false);
  }
});

test("stale or cross-scope resume evidence cannot report successful activation", async () => {
  for (const mismatch of [
    { project: "other" },
    { sequence: baseline.sequence },
    { revision: baseline.revision },
  ]) {
    const { adapter } = fixture({
      resumeJobs: async () => ({
        ...plan,
        device: baseline.device,
        project: baseline.project,
        admissionOpen: true,
        ...mismatch,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_JOB_RESUME_UNVERIFIED/,
    );
  }
});

test("reopened or unknown admission after drain blocks sequence reservation", async () => {
  for (const mismatch of [
    { admissionClosed: false },
    { admissionOpen: undefined },
    { admissionOpen: null },
    { admissionOpen: 0 },
    { activeJobs: 1 },
    { activeJobs: undefined },
  ]) {
    const { adapter, calls } = fixture(
      {
        readHealth: async () => ({
          ...baseline,
          authenticated: true,
          processIdentityVerified: true,
          catalogVerified: true,
          freshObservationVerified: true,
          admissionClosed: true,
          admissionOpen: false,
          activeJobs: 0,
          queuedJobs: 0,
          ...mismatch,
        }),
      },
      { initialIdle: true },
    );
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED/,
    );
    assert.equal(calls.includes("reserveSequence"), false);
  }
});

test("activation with reopened admission cannot record or restart a runtime", async () => {
  let active = baseline;
  const { adapter, calls } = fixture(
    {
      readHealth: async () => ({
        ...active,
        device: baseline.device,
        project: baseline.project,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        signedArtifactIdentityVerified: true,
        admissionClosed: active === baseline,
        admissionOpen: active !== baseline,
        activeJobs: active === baseline ? 0 : 1,
        queuedJobs: 0,
      }),
      activatePreparedCandidate: async () => {
        active = plan;
      },
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("restoreKnownGood"), false);
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("rollback health with reopened admission cannot finalize the journal", async () => {
  let restored = false;
  const { adapter, calls } = fixture(
    {
      activatePreparedCandidate: async () => {
        throw new Error("fixture failure");
      },
      restoreKnownGood: async () => {
        restored = true;
      },
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: !restored,
        admissionOpen: restored,
        activeJobs: restored ? 1 : 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("restoreKnownGood"), true);
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("uncorrelated recovery gate cannot authorize restart of known-good runtime", async () => {
  let healthReads = 0;
  const { adapter, calls } = fixture(
    {
      activatePreparedCandidate: async () => {
        throw new Error("fixture activation failure");
      },
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: ++healthReads !== 3,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("restoreKnownGood"), false);
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("post-resume observation must attest the actual running release", async () => {
  let observed = 0;
  const { adapter, calls } = fixture({
    readHealth: async () => {
      const phase = ++observed;
      const release = phase >= 3 ? plan : baseline;
      return {
        ...release,
        device: baseline.device,
        project: baseline.project,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: phase >= 2 && phase <= 4,
        admissionOpen: phase === 1 || phase >= 5,
        activeJobs: 0,
        queuedJobs: 0,
        signedArtifactIdentityVerified: true,
        ...(phase === 5 ? { revision: baseline.revision } : {}),
      };
    },
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RESUMED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("resumeJobs"), true);
});

test("post-resume artifact mismatch cannot be reported as activated", async () => {
  let observed = 0;
  const { adapter } = fixture({
    readHealth: async () => {
      const phase = ++observed;
      const release = phase >= 3 ? plan : baseline;
      return {
        ...release,
        device: baseline.device,
        project: baseline.project,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: phase >= 2 && phase <= 4,
        admissionOpen: phase === 1 || phase >= 5,
        activeJobs: 0,
        queuedJobs: 0,
        signedArtifactIdentityVerified: true,
        archiveSha256: phase === 5 ? "e".repeat(64) : plan.archiveSha256,
      };
    },
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RESUMED_HEALTH_UNVERIFIED/,
  );
});

test("post-resume observation must confirm the execution gate reopened", async () => {
  const { adapter, calls } = fixture(
    {
      readHealth: async () => {
        const phase = calls.filter((name) => name === "readHealth").length;
        const release = phase >= 3 ? plan : baseline;
        return {
          ...release,
          device: baseline.device,
          project: baseline.project,
          authenticated: true,
          processIdentityVerified: true,
          catalogVerified: true,
          freshObservationVerified: true,
          signedArtifactIdentityVerified: true,
          admissionClosed: phase >= 2,
          admissionOpen: false,
          activeJobs: 0,
          queuedJobs: 0,
        };
      },
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RESUMED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("resumeJobs"), true);
});

test("contradictory open and closed gate cannot reserve a sequence", async () => {
  const { adapter, calls } = fixture(
    {
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: true,
        admissionOpen: true,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("reserveSequence"), false);
});

test("unknown runtime cannot authorize recovery restart", async () => {
  let observed = 0;
  const { adapter, calls } = fixture(
    {
      activatePreparedCandidate: async () => {
        throw new Error("fixture activation failure");
      },
      readHealth: async () => ({
        ...baseline,
        revision: ++observed >= 3 ? "e".repeat(40) : baseline.revision,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("restoreKnownGood"), false);
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("contradictory open and closed gate cannot reserve a sequence", async () => {
  const { adapter, calls } = fixture(
    {
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: true,
        admissionOpen: true,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_DRAINED_HEALTH_UNVERIFIED/,
  );
  assert.equal(calls.includes("reserveSequence"), false);
});

test("unknown runtime cannot authorize recovery restart", async () => {
  let observed = 0;
  const { adapter, calls } = fixture(
    {
      activatePreparedCandidate: async () => {
        throw new Error("fixture activation failure");
      },
      readHealth: async () => ({
        ...baseline,
        revision: ++observed >= 3 ? "e".repeat(40) : baseline.revision,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    },
    { initialIdle: true },
  );
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.equal(calls.includes("restoreKnownGood"), false);
  assert.equal(calls.includes("recordOutcome"), false);
  assert.equal(calls.includes("resumeJobs"), false);
});

test("unattended tick defers authenticated active jobs before staging or admission mutation", async () => {
  const { adapter, calls } = fixture({
    readHealth: async () => ({
      ...baseline,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      admissionOpen: true,
      admissionClosed: false,
      activeJobs: 2,
      queuedJobs: 0,
    }),
  });
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "DEFERRED_ACTIVE_JOBS");
  assert.equal(result.activationAttempted, false);
  assert.equal(result.revision, baseline.revision);
  assert.deepEqual(calls, [
    "withExclusiveLock",
    "readProtectedBaseline",
    "readHealth",
  ]);
});

test("contradictory drained receipt refuses reservation even before reobserving health", async () => {
  const { adapter, calls } = fixture({
    drainJobs: async () => ({
      ...baseline,
      admissionClosed: true,
      admissionOpen: true,
      activeJobs: 0,
      queuedJobs: 0,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_JOBS_NOT_DRAINED/,
  );
  assert.equal(calls.filter((name) => name === "readHealth").length, 1);
  assert.equal(calls.includes("reserveSequence"), false);
});

test("reserve receipt must attest a protected pending journal", async () => {
  for (const mismatch of [
    { pending: false },
    { pending: undefined },
    { protected: false },
  ]) {
    const { adapter, calls } = fixture({
      reserveSequence: async () => ({
        ...plan,
        device: baseline.device,
        project: baseline.project,
        durable: true,
        protected: true,
        pending: true,
        ...mismatch,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_RESERVATION_UNVERIFIED/,
    );
    assert.equal(calls.includes("activatePreparedCandidate"), false);
    assert.equal(calls.includes("resumeJobs"), false);
  }
});

test("unfinalized or unprotected outcome never resumes project jobs", async () => {
  for (const mismatch of [
    { pending: true },
    { pending: undefined },
    { protected: false },
  ]) {
    const { adapter, calls } = fixture({
      recordOutcome: async (candidate, outcome) => ({
        ...outcome.active,
        device: baseline.device,
        project: baseline.project,
        manifestSha256: candidate.manifestSha256,
        archiveSha256: candidate.archiveSha256,
        archiveBytes: candidate.archiveBytes,
        state: outcome.state,
        durable: true,
        protected: true,
        pending: false,
        highestAcceptedSequence: candidate.sequence,
        ...mismatch,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_OUTCOME_UNVERIFIED/,
    );
    assert.equal(calls.includes("resumeJobs"), false);
  }
});

test("resume acknowledgement with simultaneous open and closed admission is rejected", async () => {
  const { adapter, calls } = fixture({
    resumeJobs: async () => ({
      ...plan,
      device: baseline.device,
      project: baseline.project,
      admissionOpen: true,
      admissionClosed: true,
      admissionOpen: false,
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_JOB_RESUME_UNVERIFIED/,
  );
  assert.equal(calls.filter((name) => name === "readHealth").length, 4);
});

test("initial unknown or contradictory admission prevents any staging", async () => {
  for (const admission of [
    {},
    { admissionOpen: true, admissionClosed: true, activeJobs: 0 },
    { admissionOpen: true, admissionClosed: false },
    { admissionOpen: true, admissionClosed: false, activeJobs: -1 },
    { admissionOpen: true, admissionClosed: false, activeJobs: 0.5 },
    { admissionOpen: false, admissionClosed: true, activeJobs: 0 },
    { admissionOpen: true, activeJobs: 0 },
  ]) {
    const { adapter, calls } = fixture({
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        ...admission,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_INITIAL_ADMISSION_UNVERIFIED/,
    );
    assert.deepEqual(calls, [
      "withExclusiveLock",
      "readProtectedBaseline",
      "readHealth",
    ]);
  }
});

test("uncorrelated drain evidence prevents sequence reservation", async () => {
  const valid = drainEvidence();
  for (const evidence of [
    {},
    { ...valid, drainReceipt: { ...valid.drainReceipt, pid: 4321 } },
    {
      ...valid,
      drainReceipt: { ...valid.drainReceipt, nativeActivationVerified: true },
    },
    {
      ...valid,
      nativeEvidence: { ...valid.nativeEvidence, agentLockVerified: false },
    },
    {
      ...valid,
      nativeEvidence: {
        ...valid.nativeEvidence,
        protectedControlFilesVerified: false,
      },
    },
    {
      ...valid,
      nativeEvidence: {
        ...valid.nativeEvidence,
        freshObservationVerified: false,
      },
    },
  ]) {
    const { adapter, calls } = fixture({
      drainJobs: async () => ({
        ...baseline,
        ...evidence,
        admissionClosed: true,
        admissionOpen: false,
        activeJobs: 0,
        queuedJobs: 0,
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_DRAIN_EVIDENCE_UNVERIFIED/,
    );
    assert.equal(calls.includes("reserveSequence"), false);
    assert.equal(calls.includes("activatePreparedCandidate"), false);
  }
});

test("legacy runtime-only path refuses signed native pair baseline", async () => {
  const { adapter, calls } = fixture({
    readProtectedBaseline: async () => ({
      ...baseline,
      nativePairManifestSha256: "f".repeat(64),
    }),
  });
  await assert.rejects(
    runWindowsUpdateTransaction(adapter),
    /WINDOWS_UPDATE_NATIVE_PAIR_REQUIRED/,
  );
  assert.deepEqual(calls, ["withExclusiveLock", "readProtectedBaseline"]);
});

test("current signed revision requires a fresh exact health observation after feed I/O", async () => {
  const { adapter, calls } = fixture({
    inspectSignedFeed: async () => ({
      ...baseline,
      state: "CURRENT_ACCEPTED_REVISION",
    }),
  });
  const result = await runWindowsUpdateTransaction(adapter);
  assert.equal(result.state, "CURRENT_HEALTH_VERIFIED");
  assert.deepEqual(calls, [
    "withExclusiveLock",
    "readProtectedBaseline",
    "readHealth",
    "inspectSignedFeed",
    "readHealth",
  ]);
});

test("current feed cannot report health after process or admission changes", async () => {
  for (const mismatch of [
    { revision: plan.revision },
    { freshObservationVerified: false },
    { processIdentityVerified: false },
    { admissionOpen: false },
    { admissionClosed: true },
  ]) {
    let reads = 0;
    const { adapter, calls } = fixture({
      inspectSignedFeed: async () => ({
        ...baseline,
        state: "CURRENT_ACCEPTED_REVISION",
      }),
      readHealth: async () => ({
        ...baseline,
        authenticated: true,
        processIdentityVerified: true,
        catalogVerified: true,
        freshObservationVerified: true,
        admissionOpen: true,
        admissionClosed: false,
        activeJobs: 0,
        queuedJobs: 0,
        ...(++reads === 2 ? mismatch : {}),
      }),
    });
    await assert.rejects(
      runWindowsUpdateTransaction(adapter),
      /WINDOWS_UPDATE_CURRENT_HEALTH_UNVERIFIED/,
    );
    assert.equal(calls.includes("prepareVerifiedCandidate"), false);
    assert.equal(calls.includes("activatePreparedCandidate"), false);
  }
});
