import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendWindowsUpdateJournalFile,
  readWindowsUpdateJournalFile,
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
