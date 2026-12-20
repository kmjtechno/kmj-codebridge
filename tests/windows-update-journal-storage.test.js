import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendWindowsUpdateJournalFile,
  readWindowsUpdateJournalFile,
  readWindowsNativeRetainedIdentities,
} from "../src/windows-update-journal-storage.js";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";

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
};

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-journal-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "update-journal.jsonl");
  fs.writeFileSync(file, JSON.stringify(baseline) + "\n", { flag: "wx" });
  return { root, file };
}

test("existing journal appends and reads back an exact reservation and rollback", (t) => {
  const { root } = fixture(t);
  const before = readWindowsUpdateJournalFile(root);
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  const reserved = appendWindowsUpdateJournalFile(root, before.sha256, pending);
  assert.equal(reserved.fileSyncVerified, true);
  assert.equal(reserved.durable, false);
  assert.equal(reserved.records, 2);
  const outcome = finishWindowsUpdateJournal(pending, {
    state: "ROLLED_BACK",
    active: baseline.active,
    device: baseline.device,
    project: baseline.project,
  });
  const finished = appendWindowsUpdateJournalFile(
    root,
    reserved.sha256,
    outcome,
  );
  assert.equal(finished.records, 3);
  assert.equal(finished.row.highestAcceptedSequence, 43);
  assert.equal(finished.row.state, "ROLLED_BACK");
  assert.deepEqual(readWindowsUpdateJournalFile(root).row, outcome);
  assert.throws(() =>
    appendWindowsUpdateJournalFile(root, finished.sha256, pending),
  );
});

test("retained identity follows only accepted native journal transitions", (t) => {
  const { root } = fixture(t);
  const native = {
    ...candidate,
    nativePairManifestSha256: "e".repeat(64),
    nativePairCandidateName: "candidate-" + candidate.revision + "-A1b2C3",
    nativeRuntimeCandidateName: "candidate-" + candidate.revision + "-D4e5F6",
  };
  const append = (row) =>
    appendWindowsUpdateJournalFile(
      root,
      readWindowsUpdateJournalFile(root).sha256,
      row,
    );
  const identity = () => readWindowsNativeRetainedIdentities(root);
  assert.equal(identity().active, null);
  const pending = reserveWindowsUpdateJournal(baseline, native);
  append(pending);
  assert.equal(identity().active, null);
  assert.deepEqual(identity().pending, pending.candidate);
  const accepted = finishWindowsUpdateJournal(pending, {
    state: "ACTIVATED",
    active: pending.candidate,
    device: baseline.device,
    project: baseline.project,
  });
  append(accepted);
  assert.deepEqual(identity().active, pending.candidate);
  assert.equal(identity().pending, null);
  const revision = "f".repeat(40);
  const second = reserveWindowsUpdateJournal(accepted, {
    ...native,
    sequence: 44,
    revision,
    nativePairManifestSha256: "a".repeat(64),
    nativePairCandidateName: "candidate-" + revision + "-A1b2C3",
    nativeRuntimeCandidateName: "candidate-" + revision + "-D4e5F6",
  });
  append(second);
  assert.deepEqual(identity().active, pending.candidate);
  assert.deepEqual(identity().pending, second.candidate);
  append(
    finishWindowsUpdateJournal(second, {
      state: "ROLLED_BACK",
      active: accepted.active,
      device: baseline.device,
      project: baseline.project,
    }),
  );
  assert.deepEqual(identity().active, pending.candidate);
  assert.equal(identity().pending, null);
  assert.equal(identity().state, "ROLLED_BACK");
});

test("stale snapshot and illegal transition leave journal bytes unchanged", (t) => {
  const { root, file } = fixture(t);
  const before = readWindowsUpdateJournalFile(root);
  const original = fs.readFileSync(file);
  const pending = reserveWindowsUpdateJournal(baseline, candidate);
  assert.throws(() =>
    appendWindowsUpdateJournalFile(root, "0".repeat(64), pending),
  );
  assert.throws(() =>
    appendWindowsUpdateJournalFile(root, before.sha256, baseline),
  );
  assert.deepEqual(fs.readFileSync(file), original);
});

test("torn tail and missing file are not repaired or recreated", (t) => {
  const { root, file } = fixture(t);
  fs.appendFileSync(file, '{"schema":1');
  const torn = fs.readFileSync(file);
  assert.throws(() => readWindowsUpdateJournalFile(root));
  assert.throws(() =>
    appendWindowsUpdateJournalFile(
      root,
      "0".repeat(64),
      reserveWindowsUpdateJournal(baseline, candidate),
    ),
  );
  assert.deepEqual(fs.readFileSync(file), torn);
  fs.unlinkSync(file);
  assert.throws(() => readWindowsUpdateJournalFile(root));
  assert.equal(fs.existsSync(file), false);
});

test("a hardlinked journal is rejected before access", (t) => {
  const { root, file } = fixture(t);
  fs.linkSync(file, path.join(root, "alias"));
  assert.throws(() => readWindowsUpdateJournalFile(root));
});

test("reservation leaves capacity for either terminal outcome", (t) => {
  const { root, file } = fixture(t);
  const limit = 1024 * 1024;
  let boundary;
  // Vary canonical scope length to find a genuine near-capacity journal:
  // the reservation itself fits, but its larger rollback outcome does not.
  for (let width = 1; width <= 64 && !boundary; width++) {
    let row = parseWindowsUpdateJournal({
      ...baseline,
      device: "d".repeat(width),
    });
    const lines = [JSON.stringify(row) + "\n"];
    let bytes = Buffer.byteLength(lines[0]);
    for (;;) {
      const next = {
        ...candidate,
        sequence: row.active.sequence + 1,
        revision: (row.active.sequence + 1).toString(16).padStart(40, "0"),
      };
      const pending = reserveWindowsUpdateJournal(row, next);
      const activated = finishWindowsUpdateJournal(pending, {
        state: "ACTIVATED",
        active: next,
        device: row.device,
        project: row.project,
      });
      const rolledBack = finishWindowsUpdateJournal(pending, {
        state: "ROLLED_BACK",
        active: row.active,
        device: row.device,
        project: row.project,
      });
      const reservationLine = JSON.stringify(pending) + "\n";
      const activationLine = JSON.stringify(activated) + "\n";
      const rollbackLine = JSON.stringify(rolledBack) + "\n";
      const reservationBytes = Buffer.byteLength(reservationLine);
      const activationBytes = Buffer.byteLength(activationLine);
      const rollbackBytes = Buffer.byteLength(rollbackLine);
      if (
        bytes + reservationBytes + activationBytes <= limit &&
        bytes + reservationBytes + rollbackBytes > limit
      ) {
        boundary = { lines, pending };
        break;
      }
      if (bytes + reservationBytes + activationBytes > limit) break;
      lines.push(reservationLine, activationLine);
      bytes += reservationBytes + activationBytes;
      row = activated;
    }
  }
  assert.ok(boundary, "fixture must isolate rollback capacity");
  const original = Buffer.from(boundary.lines.join(""));
  fs.writeFileSync(file, original);
  const before = readWindowsUpdateJournalFile(root);
  assert.throws(
    () => appendWindowsUpdateJournalFile(root, before.sha256, boundary.pending),
    /WINDOWS_UPDATE_JOURNAL_STORAGE_UNTRUSTED/,
  );
  assert.deepEqual(fs.readFileSync(file), original);
});
