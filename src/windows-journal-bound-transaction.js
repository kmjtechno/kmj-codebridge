import { runWindowsUpdateTransaction } from "./windows-update-transaction.js";
import {
  assertWindowsUpdateLockHeld,
  withWindowsUpdateLock,
} from "./windows-update-lock.js";
import {
  appendWindowsUpdateJournalFile,
  readWindowsUpdateJournalFile,
} from "./windows-update-journal-storage.js";
import {
  finishWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "./windows-update-journal.js";

function reject() {
  throw new Error("WINDOWS_UPDATE_NATIVE_JOURNAL_UNVERIFIED");
}

function candidateOf(plan, nativePair) {
  return {
    sequence: plan.sequence,
    revision: plan.revision,
    archiveSha256: plan.archiveSha256,
    manifestSha256: plan.manifestSha256,
    archiveBytes: plan.archiveBytes,
    ...(nativePair?.nativePairManifestSha256
      ? {
          nativePairManifestSha256: nativePair.nativePairManifestSha256,
          nativePairCandidateName: nativePair.nativePairCandidateName,
          nativeRuntimeCandidateName: nativePair.nativeRuntimeCandidateName,
        }
      : {}),
  };
}

// Trusted local composition only. The native adapter must independently
// attest ACLs, durable journal storage, process identity and all lifecycle
// operations. Never construct this adapter from a remote request. A failed
// append/readback retains the exclusive lock and consumes no extra sequence.
export async function runWindowsJournalBoundTransaction({
  privateRoot,
  device,
  project,
  native,
}) {
  let snapshot;
  let nativeCapability;
  // The staging/activation adapter must inherit the same unforgeable local
  // lock capability as the journal writer. Never serialize it or derive it
  // from a remote path/request. Missing or stale ownership fails closed.
  const heldCapability = () => {
    assertWindowsUpdateLockHeld(privateRoot, nativeCapability);
    return nativeCapability;
  };
  const verify = async (observed) => {
    const { row, sha256, records } = observed;
    if (row.device !== device || row.project !== project) reject();
    const evidence = await native.verifyProtectedJournal({
      sha256,
      records,
      row,
    });
    if (
      evidence?.protected !== true ||
      evidence.durable !== true ||
      evidence.freshObservationVerified !== true ||
      evidence.privateRootVerified !== true ||
      evidence.sha256 !== sha256 ||
      evidence.device !== device ||
      evidence.project !== project ||
      readWindowsUpdateJournalFile(privateRoot).sha256 !== sha256
    )
      reject();
    return observed;
  };
  const unchanged = async () => {
    const current = readWindowsUpdateJournalFile(privateRoot);
    if (current.sha256 !== snapshot?.sha256) reject();
    return verify(current);
  };
  const append = async (row) => {
    const previous = await unchanged();
    const written = appendWindowsUpdateJournalFile(
      privateRoot,
      previous.sha256,
      row,
    );
    if (
      written.fileSyncVerified !== true ||
      written.records !== previous.records + 1
    )
      reject();
    snapshot = await verify(written);
    return snapshot.row;
  };
  // Independently admit the existing protected root before creating a lock.
  const initial = await verify(readWindowsUpdateJournalFile(privateRoot));
  return runWindowsUpdateTransaction({
    // This journal-bound native entrypoint must never accept a runtime-only
    // activation as a complete signed Supervisor + runtime V2 release.
    nativePairRequired: true,
    withExclusiveLock: (operation) =>
      withWindowsUpdateLock(privateRoot, async (capability) => {
        nativeCapability = capability;
        try {
          snapshot = await verify(readWindowsUpdateJournalFile(privateRoot));
          if (snapshot.sha256 !== initial.sha256) reject();
          return await operation();
        } finally {
          nativeCapability = undefined;
        }
      }),
    readProtectedBaseline: async () => {
      const { row } = await unchanged();
      if (row.state !== "READY") reject();
      return {
        ...row.active,
        device,
        project,
        protected: true,
        pending: false,
        highestAcceptedSequence: row.highestAcceptedSequence,
      };
    },
    readHealth: () => native.readHealth(),
    inspectSignedFeed: (baseline) => native.inspectSignedFeed(baseline),
    prepareVerifiedCandidate: (plan) =>
      native.prepareVerifiedCandidate(plan, heldCapability()),
    drainJobs: () => native.drainJobs(),
    reserveSequence: async (baseline, plan, nativePair) => {
      const { row } = await unchanged();
      if (
        baseline.device !== device ||
        baseline.project !== project ||
        baseline.sequence !== row.active.sequence ||
        baseline.revision !== row.active.revision
      )
        reject();
      const candidate = candidateOf(plan, nativePair);
      if (
        !nativePair?.nativePairManifestSha256 ||
        !nativePair.nativePairCandidateName ||
        !nativePair.nativeRuntimeCandidateName
      )
        reject();
      await append(reserveWindowsUpdateJournal(row, candidate));
      return {
        ...candidate,
        device,
        project,
        durable: true,
        protected: true,
        pending: true,
      };
    },
    activatePreparedCandidate: (plan, pairIdentity) =>
      native.activatePreparedCandidate(plan, pairIdentity, heldCapability()),
    restoreKnownGood: (baseline) =>
      native.restoreKnownGood(baseline, heldCapability()),
    recordOutcome: async (plan, outcome, nativePair) => {
      const { row } = await unchanged();
      const candidate = candidateOf(plan, nativePair);
      if (
        !nativePair?.nativePairManifestSha256 ||
        !nativePair.nativePairCandidateName ||
        !nativePair.nativeRuntimeCandidateName ||
        row.state !== "PENDING" ||
        Object.keys(candidate).some(
          (key) => candidate[key] !== row.candidate[key],
        )
      )
        reject();
      const terminal = await append(
        finishWindowsUpdateJournal(row, {
          ...outcome,
          device,
          project,
        }),
      );
      return {
        ...candidate,
        // Reservation identity and running identity are distinct on rollback.
        // Preserve the consumed candidate's digest and exact stage slots.
        sequence: terminal.active.sequence,
        revision: terminal.active.revision,
        activeNativePairManifestSha256:
          terminal.active.nativePairManifestSha256 ?? null,
        device,
        project,
        state: outcome.state,
        durable: true,
        protected: true,
        pending: false,
        highestAcceptedSequence: terminal.highestAcceptedSequence,
      };
    },
    resumeJobs: async () => {
      const terminal = await unchanged();
      if (terminal.row.state === "PENDING") reject();
      return native.resumeJobs(
        { row: terminal.row, sha256: terminal.sha256 },
        heldCapability(),
      );
    },
  });
}
