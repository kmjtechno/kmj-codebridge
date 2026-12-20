import test from "node:test";
import assert from "node:assert/strict";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";

// These literal exact-byte records match native_journal_state_machine_test.cpp.
// Native Windows must reject noncanonical fields instead of silently
// accepting a different JSON representation from the JS updater.
const a = "a".repeat(40);
const b = "b".repeat(40);
const c = "c".repeat(40);
const archive = "a".repeat(64);
const manifest = "b".repeat(64);

const initial = parseWindowsUpdateJournal({
  schema: 1,
  state: "READY",
  device: "p520",
  project: "codebridge",
  active: { sequence: 61, revision: a },
  highestAcceptedSequence: 61,
});
const next = {
  sequence: 62,
  revision: b,
  archiveSha256: archive,
  manifestSha256: manifest,
  archiveBytes: 512,
};
const pending = reserveWindowsUpdateJournal(initial, next);
const activated = finishWindowsUpdateJournal(pending, {
  state: "ACTIVATED",
  active: { sequence: 62, revision: b },
  device: "p520",
  project: "codebridge",
});
const later = reserveWindowsUpdateJournal(activated, {
  ...next,
  sequence: 63,
  revision: c,
});
const rolledBack = finishWindowsUpdateJournal(later, {
  state: "ROLLED_BACK",
  active: { sequence: 62, revision: b },
  device: "p520",
  project: "codebridge",
});

function base(active, highest, state) {
  return (
    '{"schema":1,"device":"p520","project":"codebridge","active":' +
    active +
    ',"highestAcceptedSequence":' +
    highest +
    ',"state":"' +
    state +
    '"'
  );
}
function release(sequence, revision) {
  return '{"sequence":' + sequence + ',"revision":"' + revision + '"}';
}
function candidate(sequence, revision) {
  return (
    '{"sequence":' +
    sequence +
    ',"revision":"' +
    revision +
    '","archiveSha256":"' +
    archive +
    '","manifestSha256":"' +
    manifest +
    '","archiveBytes":512}'
  );
}

test("native v1 journal canonical READY/PENDING/ACTIVATED bytes match JS", () => {
  const expectedInitial = base(release(61, a), 61, "READY") + "}";
  const expectedPending =
    base(release(61, a), 62, "PENDING") +
    ',"candidate":' +
    candidate(62, b) +
    "}";
  const expectedActivated = base(release(62, b), 62, "READY") + "}";
  assert.equal(JSON.stringify(initial), expectedInitial);
  assert.equal(JSON.stringify(pending), expectedPending);
  assert.equal(JSON.stringify(activated), expectedActivated);
});

test("native v1 terminal ROLLED_BACK retains candidate and watermark", () => {
  const expectedLater =
    base(release(62, b), 63, "PENDING") +
    ',"candidate":' +
    candidate(63, c) +
    "}";
  const expectedRollback =
    base(release(62, b), 63, "ROLLED_BACK") +
    ',"candidate":' +
    candidate(63, c) +
    "}";
  assert.equal(JSON.stringify(later), expectedLater);
  assert.equal(JSON.stringify(rolledBack), expectedRollback);
  assert.equal(rolledBack.highestAcceptedSequence, 63);
  assert.equal(rolledBack.active.sequence, 62);
});
