import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runWindowsJournalBoundTransaction } from "../src/windows-journal-bound-transaction.js";
import { readWindowsUpdateJournalFile } from "../src/windows-update-journal-storage.js";
import { assertWindowsUpdateLockHeld } from "../src/windows-update-lock.js";
import { parseWindowsUpdateJournal } from "../src/windows-update-journal.js";

function fixture(
  t,
  { rejectPending = false, rollback = false, nativeBaseline = false } = {},
) {
  const privateRoot = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-journal-tx-"),
  );
  t.after(() => fs.rmSync(privateRoot, { recursive: true, force: true }));
  const device = "studio";
  const project = "calibration";
  const baseline = parseWindowsUpdateJournal({
    schema: 1,
    state: "READY",
    device,
    project,
    active: {
      sequence: 42,
      revision: "a".repeat(40),
      ...(nativeBaseline ? { nativePairManifestSha256: "e".repeat(64) } : {}),
    },
    highestAcceptedSequence: 42,
  });
  fs.writeFileSync(
    path.join(privateRoot, "update-journal.jsonl"),
    JSON.stringify(baseline) + "\n",
    { flag: "wx" },
  );
  const plan = {
    state: "NEW_SIGNED_RELEASE_CANDIDATE",
    sequence: 43,
    revision: "b".repeat(40),
    runningRevision: baseline.active.revision,
    archiveSha256: "c".repeat(64),
    manifestSha256: "d".repeat(64),
    archiveBytes: 2048,
  };
  const calls = [];
  let expectedRollback = rollback;
  let active = baseline.active;
  let closed = false;
  const token = "12345678-1234-1234-1234-123456789abc";
  const agentOwner = "23456789-1234-1234-1234-123456789abc";
  const pid = 1234;
  const read = () => readWindowsUpdateJournalFile(privateRoot);
  const native = {
    verifyProtectedJournal: async ({ row, sha256 }) => ({
      protected: true,
      durable: !rejectPending || row.state !== "PENDING",
      freshObservationVerified: true,
      privateRootVerified: true,
      sha256,
      device,
      project,
    }),
    readHealth: async () => ({
      ...active,
      device,
      project,
      authenticated: true,
      processIdentityVerified: true,
      catalogVerified: true,
      freshObservationVerified: true,
      signedArtifactIdentityVerified: true,
      nativePairManifestSha256:
        active.nativePairManifestSha256 ?? "f".repeat(64),
      nativePairCandidateName: `candidate-${plan.revision}-A1b2C3`,
      nativeRuntimeCandidateName: `candidate-${plan.revision}-B2c3D4`,
      nativeSupervisorProcessIdentityVerified: true,
      nativeRuntimeProcessIdentityVerified: true,
      nativeOwnerControlFileIdentityVerified: true,
      admissionOpen: !closed,
      admissionClosed: closed,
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
      nativePairManifestSha256: "f".repeat(64),
      nativePairBytesVerified: true,
      nativePairAclSnapshotVerified: true,
      nativePairActivationAttempted: false,
      nativePairCandidateName: `candidate-${plan.revision}-A1b2C3`,
      nativeRuntimeCandidateName: `candidate-${plan.revision}-B2c3D4`,
    }),
    drainJobs: async () => {
      closed = true;
      return {
        ...active,
        device,
        project,
        admissionOpen: false,
        admissionClosed: true,
        activeJobs: 0,
        queuedJobs: 0,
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
    },
    activatePreparedCandidate: async (_candidate, trustedPair) => {
      calls.push("activate");
      assert.deepEqual(trustedPair, {
        nativePairManifestSha256: "f".repeat(64),
        nativePairCandidateName: `candidate-${plan.revision}-A1b2C3`,
        nativeRuntimeCandidateName: `candidate-${plan.revision}-B2c3D4`,
      });
      const { row, records } = read();
      assert.equal(records, 2);
      assert.equal(row.state, "PENDING");
      assert.equal(row.highestAcceptedSequence, 43);
      assert.equal(row.candidate.nativePairManifestSha256, "f".repeat(64));
      assert.equal(
        row.candidate.nativePairCandidateName,
        `candidate-${plan.revision}-A1b2C3`,
      );
      assert.equal(
        row.candidate.nativeRuntimeCandidateName,
        `candidate-${plan.revision}-B2c3D4`,
      );
      if (rollback) throw new Error("fixture activation failure");
      active = plan;
    },
    restoreKnownGood: async () => {
      calls.push("restore");
      active = baseline.active;
    },
    resumeJobs: async ({ row, sha256 }) => {
      calls.push("resume");
      assert.equal(read().sha256, sha256);
      assert.equal(read().records, 3);
      assert.equal(row.state, expectedRollback ? "ROLLED_BACK" : "READY");
      closed = false;
      return {
        ...active,
        device,
        project,
        admissionOpen: true,
        admissionClosed: false,
      };
    },
  };
  return {
    options: { privateRoot, device, project, native },
    calls,
    read,
    lock: path.join(privateRoot, "update-transaction.lock"),
    expectRollback: () => {
      expectedRollback = true;
    },
  };
}

test("transaction commits actual journal before activation and resume", async (t) => {
  const { options, calls, read, lock } = fixture(t);
  const result = await runWindowsJournalBoundTransaction(options);
  assert.equal(result.state, "ACTIVATED");
  assert.deepEqual(calls, ["activate", "resume"]);
  assert.equal(read().row.active.sequence, 43);
  assert.equal(read().row.active.nativePairManifestSha256, "f".repeat(64));
  assert.equal(read().row.highestAcceptedSequence, 43);
  // READY intentionally omits candidate identity; the immutable PENDING
  // record retains its SHA while the accepted sequence is active.
  assert.equal(Object.hasOwn(read().row, "candidate"), false);
  const journal = fs
    .readFileSync(
      path.join(options.privateRoot, "update-journal.jsonl"),
      "utf8",
    )
    .trimEnd()
    .split("\n")
    .map((line) => parseWindowsUpdateJournal(JSON.parse(line)));
  assert.equal(journal.length, 3);
  assert.equal(journal[1].state, "PENDING");
  assert.equal(journal[1].candidate.nativePairManifestSha256, "f".repeat(64));
  assert.equal(
    journal[1].candidate.nativePairCandidateName,
    `candidate-${"b".repeat(40)}-A1b2C3`,
  );
  assert.equal(journal[2].state, "READY");
  assert.equal(fs.existsSync(lock), false);
});

test("rollback preserves consumed sequence in the actual journal", async (t) => {
  const { options, calls, read, lock } = fixture(t, { rollback: true });
  const result = await runWindowsJournalBoundTransaction(options);
  assert.equal(result.state, "ROLLED_BACK");
  assert.deepEqual(calls, ["activate", "restore", "resume"]);
  assert.equal(read().row.active.sequence, 42);
  assert.equal(read().row.highestAcceptedSequence, 43);
  assert.equal(fs.existsSync(lock), false);
});

test("rollback to an earlier native pair preserves both distinct identities", async (t) => {
  const { options, calls, read, lock } = fixture(t, {
    rollback: true,
    nativeBaseline: true,
  });
  const result = await runWindowsJournalBoundTransaction(options);
  assert.equal(result.state, "ROLLED_BACK");
  assert.equal(result.rollbackHealthVerified, true);
  assert.equal(result.nativePairActivationVerified, false);
  assert.deepEqual(calls, ["activate", "restore", "resume"]);
  const { row } = read();
  assert.equal(row.active.nativePairManifestSha256, "e".repeat(64));
  assert.equal(row.candidate.nativePairManifestSha256, "f".repeat(64));
  assert.equal(row.highestAcceptedSequence, 43);
  assert.equal(fs.existsSync(lock), false);
});

test("missing native durability evidence preserves pending journal and lock", async (t) => {
  const { options, calls, read, lock } = fixture(t, { rejectPending: true });
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_UPDATE_NATIVE_JOURNAL_UNVERIFIED/,
  );
  assert.deepEqual(calls, []);
  assert.equal(read().row.state, "PENDING");
  assert.equal(read().row.highestAcceptedSequence, 43);
  assert.equal(fs.existsSync(lock), true);
});

test("unverified root or wrong journal scope does not acquire lock", async (t) => {
  const { options, read, lock } = fixture(t);
  const verify = options.native.verifyProtectedJournal;
  options.native.verifyProtectedJournal = async (input) => ({
    ...(await verify(input)),
    privateRootVerified: false,
  });
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_UPDATE_NATIVE_JOURNAL_UNVERIFIED/,
  );
  assert.equal(read().records, 1);
  assert.equal(fs.existsSync(lock), false);
  await assert.rejects(
    runWindowsJournalBoundTransaction({ ...options, project: "wrong" }),
    /WINDOWS_UPDATE_NATIVE_JOURNAL_UNVERIFIED/,
  );
  assert.equal(fs.existsSync(lock), false);
});

test("native pair staging without verified ACL, bytes or exact release cannot drain", async (t) => {
  for (const field of [
    "nativePairManifestSha256",
    "nativePairBytesVerified",
    "nativePairAclSnapshotVerified",
    "nativePairCandidateName",
    "nativeRuntimeCandidateName",
  ]) {
    const { options, calls, read } = fixture(t);
    const original = options.native.prepareVerifiedCandidate;
    options.native.prepareVerifiedCandidate = async (plan) => {
      const stage = await original(plan);
      delete stage[field];
      return stage;
    };
    await assert.rejects(
      runWindowsJournalBoundTransaction(options),
      /WINDOWS_NATIVE_PAIR_STAGE_UNVERIFIED/,
    );
    assert.deepEqual(calls, []);
    assert.equal(read().row.state, "READY");
    assert.equal(read().records, 1);
  }
});

test("unverified native Supervisor process after activation rolls back", async (t) => {
  const { options, calls, read, expectRollback } = fixture(t);
  expectRollback();
  const original = options.native.readHealth;
  let reads = 0;
  options.native.readHealth = async () => {
    const health = await original();
    reads++;
    return reads >= 3 && reads <= 3
      ? { ...health, nativeSupervisorProcessIdentityVerified: false }
      : health;
  };
  const result = await runWindowsJournalBoundTransaction(options);
  assert.equal(result.state, "ROLLED_BACK");
  assert.deepEqual(calls, ["activate", "restore", "resume"]);
  assert.equal(read().row.active.sequence, 42);
  assert.equal(read().row.highestAcceptedSequence, 43);
});

test("post-resume native pair identity drift never returns LIVE success", async (t) => {
  const { options, calls, read, lock } = fixture(t);
  const original = options.native.readHealth;
  options.native.readHealth = async () => {
    const health = await original();
    return calls.includes("resume")
      ? { ...health, nativePairManifestSha256: "e".repeat(64) }
      : health;
  };
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_UPDATE_RESUMED_HEALTH_UNVERIFIED/,
  );
  assert.deepEqual(calls, ["activate", "resume"]);
  assert.equal(read().row.active.sequence, 43);
  assert.equal(fs.existsSync(lock), true);
});

test("terminal candidate drift prevents resume and retains the real journal lock", async (t) => {
  for (const mismatch of [
    { nativePairManifestSha256: "e".repeat(64) },
    { nativeSupervisorProcessIdentityVerified: false },
    { freshObservationVerified: false },
    { admissionOpen: true, admissionClosed: false },
    { activeJobs: 1 },
    { queuedJobs: 1 },
  ]) {
    const { options, calls, read, lock } = fixture(t);
    const original = options.native.readHealth;
    options.native.readHealth = async () => {
      const health = await original();
      return read().records === 3 ? { ...health, ...mismatch } : health;
    };
    await assert.rejects(
      runWindowsJournalBoundTransaction(options),
      /WINDOWS_UPDATE_PRE_RESUME_HEALTH_UNVERIFIED/,
    );
    assert.deepEqual(calls, ["activate"]);
    assert.equal(read().row.state, "READY");
    assert.equal(read().row.highestAcceptedSequence, 43);
    assert.equal(read().records, 3);
    assert.equal(fs.existsSync(lock), true);
  }
});

test("terminal rollback drift cannot resume an unverified predecessor", async (t) => {
  const { options, calls, read, lock } = fixture(t, {
    rollback: true,
    nativeBaseline: true,
  });
  const original = options.native.readHealth;
  options.native.readHealth = async () => {
    const health = await original();
    return read().records === 3
      ? { ...health, nativeRuntimeProcessIdentityVerified: false }
      : health;
  };
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_UPDATE_PRE_RESUME_HEALTH_UNVERIFIED/,
  );
  assert.deepEqual(calls, ["activate", "restore"]);
  assert.equal(read().row.state, "ROLLED_BACK");
  assert.equal(read().row.active.sequence, 42);
  assert.equal(read().row.highestAcceptedSequence, 43);
  assert.equal(read().records, 3);
  assert.equal(fs.existsSync(lock), true);
});

test("native pair staging and activation share one real exclusive lock", async (t) => {
  const { options, calls } = fixture(t);
  let stagingCapability;
  const stage = options.native.prepareVerifiedCandidate;
  options.native.prepareVerifiedCandidate = async (plan, capability) => {
    assertWindowsUpdateLockHeld(options.privateRoot, capability);
    stagingCapability = capability;
    return stage(plan);
  };
  const activate = options.native.activatePreparedCandidate;
  options.native.activatePreparedCandidate = async (
    plan,
    pairIdentity,
    capability,
  ) => {
    assert.equal(capability, stagingCapability);
    assertWindowsUpdateLockHeld(options.privateRoot, capability);
    assert.deepEqual(pairIdentity, {
      nativePairManifestSha256: "f".repeat(64),
      nativePairCandidateName: `candidate-${plan.revision}-A1b2C3`,
      nativeRuntimeCandidateName: `candidate-${plan.revision}-B2c3D4`,
    });
    return activate(plan, pairIdentity);
  };
  const result = await runWindowsJournalBoundTransaction(options);
  assert.equal(result.state, "ACTIVATED");
  assert.deepEqual(calls, ["activate", "resume"]);
  assert.throws(
    () => assertWindowsUpdateLockHeld(options.privateRoot, stagingCapability),
    /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
  );
});

test("rollback refuses a substituted native pair at the recovery gate", async (t) => {
  const { options, calls, read, lock } = fixture(t);
  const original = options.native.readHealth;
  let reads = 0;
  options.native.readHealth = async () => {
    const health = await original();
    if (++reads < 3) return health;
    return { ...health, nativePairManifestSha256: "e".repeat(64) };
  };
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_UPDATE_RECOVERY_REQUIRED/,
  );
  assert.deepEqual(calls, ["activate"]);
  assert.equal(read().row.state, "PENDING");
  assert.equal(fs.existsSync(lock), true);
});

test("native rollback refuses a case-aliased staging slot", async (t) => {
  const { options, calls, read } = fixture(t);
  const original = options.native.prepareVerifiedCandidate;
  options.native.prepareVerifiedCandidate = async (plan) => {
    const stage = await original(plan);
    return {
      ...stage,
      nativeRuntimeCandidateName: stage.nativePairCandidateName.toLowerCase(),
    };
  };
  await assert.rejects(
    runWindowsJournalBoundTransaction(options),
    /WINDOWS_NATIVE_PAIR_STAGE_UNVERIFIED/,
  );
  assert.deepEqual(calls, []);
  assert.equal(read().row.state, "READY");
});
