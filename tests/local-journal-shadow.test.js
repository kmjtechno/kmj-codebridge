import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  importLocalJournalSnapshot,
  verifyLocalJournalSnapshot,
} from "../src/local-journal-shadow.js";

function record(id, key, state = "succeeded", project = "project-a") {
  return {
    name: id + ".json",
    bytes: Buffer.from(
      JSON.stringify({ id, project, key, fingerprint: "fixture", state }) +
        "\n",
    ),
  };
}

test("shadow import survives reopen and preserves exact original bytes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-journal-shadow-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, "fixture.sqlite");
  const records = [
    record("job-1", "request-1"),
    record("job-2", "request-2", "running"),
    record("job-3", undefined, "interrupted"),
  ];
  let db = new DatabaseSync(filename);
  const receipt = importLocalJournalSnapshot(db, records);
  assert.equal(receipt.count, 3);
  assert.equal(receipt.activation, false);
  db.close();
  db = new DatabaseSync(filename);
  try {
    assert.deepEqual(verifyLocalJournalSnapshot(db, records), receipt);
    assert.throws(() => importLocalJournalSnapshot(db, records));
    assert.deepEqual(verifyLocalJournalSnapshot(db, records), receipt);
    const altered = [
      record("job-1", "request-1", "failed"),
      ...records.slice(1),
    ];
    assert.throws(
      () => verifyLocalJournalSnapshot(db, altered),
      /SNAPSHOT_MANIFEST_MISMATCH/,
    );
    db.prepare("UPDATE snapshot_jobs SET state = ? WHERE id = ?").run(
      "failed",
      "job-1",
    );
    assert.throws(
      () => verifyLocalJournalSnapshot(db, records),
      /SNAPSHOT_RECORD_MISMATCH/,
    );
  } finally {
    db.close();
  }
});

test("invalid records never produce a partial shadow snapshot", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.throws(
      () =>
        importLocalJournalSnapshot(db, [
          record("job-1", "same"),
          record("job-2", "same"),
        ]),
      /SNAPSHOT_DUPLICATE_KEY/,
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_master").get().n,
      0,
    );
    const records = [
      record("job-1", "same"),
      record("job-2", "same", "queued", "project-b"),
    ];
    assert.equal(importLocalJournalSnapshot(db, records).verified, true);
  } finally {
    db.close();
  }
});
