import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";
import {
  readWindowsNativeRetainedIdentities,
  readWindowsUpdateJournalFile,
  appendWindowsUpdateJournalFile,
} from "../src/windows-update-journal-storage.js";

const revision = "a".repeat(40);
const nextRevision = "b".repeat(40);
const native = {
  sequence: 62,
  revision,
  nativePairManifestSha256: "c".repeat(64),
  archiveSha256: "d".repeat(64),
  manifestSha256: "e".repeat(64),
  nativePairCandidateName: "candidate-" + revision + "-Abc123",
  nativeRuntimeCandidateName: "candidate-" + revision + "-Def456",
  archiveBytes: 512,
};
const genesis = {
  schema: 1,
  device: "p520",
  project: "codebridge",
  active: {
    sequence: native.sequence,
    revision,
    nativePairManifestSha256: native.nativePairManifestSha256,
  },
  highestAcceptedSequence: 62,
  state: "READY",
  nativeBootstrap: native,
};

function fixture(t, initial = genesis) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-genesis-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "update-journal.jsonl");
  fs.writeFileSync(
    file,
    JSON.stringify(parseWindowsUpdateJournal(initial)) + "\n",
    {
      flag: "wx",
    },
  );
  return { root, file };
}

test("signed first-install identity remains available for native readback", (t) => {
  const { root } = fixture(t);
  const observed = readWindowsNativeRetainedIdentities(root);
  assert.equal(observed.state, "READY");
  assert.deepEqual(observed.active, native);
  assert.equal(observed.pending, null);
  assert.equal(readWindowsUpdateJournalFile(root).row.active.sequence, 62);
});

test("first native pair remains retained across later rollback", (t) => {
  const { root } = fixture(t);
  const next = {
    ...native,
    sequence: 63,
    revision: nextRevision,
    nativePairManifestSha256: "f".repeat(64),
    nativePairCandidateName: "candidate-" + nextRevision + "-Abc789",
    nativeRuntimeCandidateName: "candidate-" + nextRevision + "-Def789",
  };
  const pending = reserveWindowsUpdateJournal(genesis, next);
  assert.equal(Object.hasOwn(pending, "nativeBootstrap"), false);
  const append = (row) =>
    appendWindowsUpdateJournalFile(
      root,
      readWindowsUpdateJournalFile(root).sha256,
      row,
    );
  append(pending);
  assert.deepEqual(readWindowsNativeRetainedIdentities(root).active, native);
  append(
    finishWindowsUpdateJournal(pending, {
      state: "ROLLED_BACK",
      active: genesis.active,
      device: genesis.device,
      project: genesis.project,
    }),
  );
  const after = readWindowsNativeRetainedIdentities(root);
  assert.deepEqual(after.active, native);
  assert.equal(after.pending, null);
  assert.equal(after.state, "ROLLED_BACK");
});

test("signed first native pair can be superseded only by a valid accepted candidate", (t) => {
  const { root } = fixture(t);
  const next = {
    ...native,
    sequence: 63,
    revision: nextRevision,
    nativePairManifestSha256: "f".repeat(64),
    nativePairCandidateName: "candidate-" + nextRevision + "-Abc789",
    nativeRuntimeCandidateName: "candidate-" + nextRevision + "-Def789",
  };
  const pending = reserveWindowsUpdateJournal(genesis, next);
  const activated = finishWindowsUpdateJournal(pending, {
    state: "ACTIVATED",
    active: next,
    device: genesis.device,
    project: genesis.project,
  });
  appendWindowsUpdateJournalFile(
    root,
    readWindowsUpdateJournalFile(root).sha256,
    pending,
  );
  appendWindowsUpdateJournalFile(
    root,
    readWindowsUpdateJournalFile(root).sha256,
    activated,
  );
  assert.deepEqual(readWindowsNativeRetainedIdentities(root).active, next);
});

test("malformed, incomplete and replayed genesis never establish active native custody", (t) => {
  const bad = [
    { ...genesis, nativeBootstrap: undefined },
    {
      ...genesis,
      active: { ...genesis.active, nativePairManifestSha256: "0".repeat(64) },
    },
    { ...genesis, nativeBootstrap: { ...native, archiveBytes: 0 } },
    { ...genesis, nativeBootstrap: { ...native, sequence: 61 } },
    {
      ...genesis,
      nativeBootstrap: {
        ...native,
        nativeRuntimeCandidateName: native.nativePairCandidateName,
      },
    },
    {
      ...genesis,
      nativeBootstrap: {
        ...native,
        nativeRuntimeCandidateName: "candidate-" + revision + "-aBC123",
      },
    },
    {
      ...genesis,
      nativeBootstrap: { ...native, nativePairCandidateName: undefined },
    },
  ];
  for (const row of bad.slice(1)) {
    assert.throws(
      () => parseWindowsUpdateJournal(row),
      /WINDOWS_UPDATE_JOURNAL_INVALID/,
    );
  }
  const { root, file } = fixture(t);
  const before = fs.readFileSync(file);
  fs.appendFileSync(
    file,
    JSON.stringify(parseWindowsUpdateJournal(genesis)) + "\n",
  );
  assert.throws(() => readWindowsNativeRetainedIdentities(root));
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([before, before]));
});
