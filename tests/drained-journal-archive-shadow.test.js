import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DurableJobArchive } from "../src/job-archive.js";
import {
  captureDrainedJournalArchive,
  importDrainedJournalArchiveShadow,
  verifyDrainedJournalArchiveShadow,
} from "../src/drained-journal-archive-shadow.js";

const linuxOnly = { skip: process.platform !== "linux" };
const stamp = "2026-12-06T00:00:00.000Z";
function job(id, key, project = "p1") {
  return {
    id,
    project,
    gate: "check",
    key,
    fingerprint: "a".repeat(64),
    state: "succeeded",
    queuedAt: stamp,
    startedAt: stamp,
    endedAt: stamp,
    exitCode: 0,
    output: "synthetic log",
    truncated: false,
  };
}

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-drained-shadow-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "jobs");
  fs.mkdirSync(root, { mode: 0o700 });
  const write = (value) =>
    fs.writeFileSync(
      path.join(root, value.id + ".json"),
      JSON.stringify(value) + "\n",
      { mode: 0o600 },
    );
  const archive = new DurableJobArchive(root);
  return { root, base, write, archive };
}

test(
  "drained shadow preserves journal and authenticated archive bytes after reopen",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.write(job("current", "key-current"));
    f.archive.add(job("archived", "key-archive"));
    const overlap = job("overlap", "key-overlap");
    f.write(overlap);
    f.archive.add(overlap);
    const snapshot = captureDrainedJournalArchive(f.root);
    assert.deepEqual(
      { ...snapshot.receipt, manifest: undefined },
      {
        journalCount: 2,
        archiveCount: 2,
        uniqueJobs: 3,
        overlapCount: 1,
        requestKeys: 3,
        manifest: undefined,
        activation: false,
      },
    );
    assert.equal(
      snapshot.entries.some((entry) => entry.name === ".hmac-key"),
      false,
    );
    const dbFile = path.join(f.base, "shadow.sqlite");
    let db = new DatabaseSync(dbFile);
    const receipt = importDrainedJournalArchiveShadow(db, snapshot);
    assert.equal(receipt.verified, true);
    assert.equal(receipt.activation, false);
    db.close();
    db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      assert.deepEqual(
        verifyDrainedJournalArchiveShadow(
          db,
          captureDrainedJournalArchive(f.root),
        ),
        receipt,
      );
    } finally {
      db.close();
    }
    assert.deepEqual(
      captureDrainedJournalArchive(f.root).receipt,
      snapshot.receipt,
    );
  },
);

test("archive-only jobs retain exact request-key inventory", linuxOnly, (t) => {
  const f = fixture(t);
  f.archive.add(job("a", "key", "p1"));
  f.archive.add(job("b", "key", "p2"));
  const snapshot = captureDrainedJournalArchive(f.root);
  assert.equal(snapshot.receipt.journalCount, 0);
  assert.equal(snapshot.receipt.archiveCount, 2);
  assert.equal(snapshot.receipt.requestKeys, 2);
  const db = new DatabaseSync(":memory:");
  try {
    assert.equal(
      importDrainedJournalArchiveShadow(db, snapshot).verified,
      true,
    );
  } finally {
    db.close();
  }
});

test(
  "drained snapshot rejects active jobs and ambiguous temporary files",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.write({ ...job("running", "key"), state: "running" });
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /DRAINED_SNAPSHOT_JOB_INVALID/,
    );
    fs.unlinkSync(path.join(f.root, "running.json"));
    fs.writeFileSync(path.join(f.root, ".unknown.tmp"), "partial");
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /DRAINED_SNAPSHOT_UNRECONCILED_ENTRY/,
    );
  },
);

test(
  "archive and journal conflicts cannot silently lose idempotency",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.archive.add(job("old", "same-key"));
    f.write(job("different", "same-key"));
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /DRAINED_SNAPSHOT_REQUEST_KEY_CONFLICT/,
    );
    fs.unlinkSync(path.join(f.root, "different.json"));
    f.write({ ...job("old", "same-key"), state: "failed" });
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /DRAINED_SNAPSHOT_OVERLAP_CONFLICT/,
    );
  },
);

test(
  "archive tamper and pending entries are denied without mutating source",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.archive.add(job("old", "key"));
    const filename = path.join(f.root, "job-archive", "old.entry");
    const original = fs.readFileSync(filename);
    const modified = JSON.parse(original);
    modified.mac = "0".repeat(64);
    fs.writeFileSync(filename, JSON.stringify(modified));
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /CORRUPT_JOB_ARCHIVE/,
    );
    assert.equal(fs.readFileSync(filename, "utf8"), JSON.stringify(modified));
    fs.writeFileSync(filename, original);
    const pending = path.join(f.root, "job-archive", ".pending-a");
    fs.writeFileSync(pending, "partial", { mode: 0o600 });
    assert.throws(
      () => captureDrainedJournalArchive(f.root),
      /DRAINED_SNAPSHOT_UNRECONCILED_ARCHIVE/,
    );
    assert.equal(fs.existsSync(pending), true);
  },
);

test("nonprivate or linked journal bytes are denied", linuxOnly, (t) => {
  const f = fixture(t);
  f.write(job("a", "key"));
  const filename = path.join(f.root, "a.json");
  fs.chmodSync(filename, 0o644);
  assert.throws(
    () => captureDrainedJournalArchive(f.root),
    /DRAINED_SNAPSHOT_FILE_UNTRUSTED/,
  );
  fs.chmodSync(filename, 0o600);
  fs.linkSync(filename, path.join(f.base, "external-link"));
  assert.throws(
    () => captureDrainedJournalArchive(f.root),
    /DRAINED_SNAPSHOT_FILE_UNTRUSTED/,
  );
});

test(
  "failed shadow import is transactional and existing verified copy is not replaced",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.write(job("a", "key"));
    const snapshot = captureDrainedJournalArchive(f.root);
    const db = new DatabaseSync(":memory:");
    try {
      const altered = {
        ...snapshot,
        entries: [{ ...snapshot.entries[0], sha: "f".repeat(64) }],
      };
      assert.throws(
        () => importDrainedJournalArchiveShadow(db, altered),
        /DRAINED_SHADOW_RECORD_MISMATCH/,
      );
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM sqlite_master").get().n,
        0,
      );
      const receipt = importDrainedJournalArchiveShadow(db, snapshot);
      assert.throws(() => importDrainedJournalArchiveShadow(db, snapshot));
      assert.deepEqual(
        verifyDrainedJournalArchiveShadow(db, snapshot),
        receipt,
      );
      db.prepare("UPDATE shadow_entries SET state = ?").run("failed");
      assert.throws(
        () => verifyDrainedJournalArchiveShadow(db, snapshot),
        /DRAINED_SHADOW_RECORD_MISMATCH/,
      );
    } finally {
      db.close();
    }
  },
);

test(
  "owner-local command creates and reopens only a new private shadow",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.write(job("a", "key-a"));
    f.archive.add(job("b", "key-b"));
    const script = fileURLToPath(
      new URL("../scripts/drained-journal-archive-shadow.mjs", import.meta.url),
    );
    const output = path.join(f.base, "shadow.sqlite");
    const run = (target) =>
      execFileSync(
        process.execPath,
        [
          script,
          "--snapshot",
          f.root,
          "--output",
          target,
          "--confirm-private-drained-copy",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    const before = captureDrainedJournalArchive(f.root).receipt;
    const raw = run(output);
    const receipt = JSON.parse(raw);
    assert.equal(receipt.status, "PRIVATE_COPY_SHADOW_REOPEN_VERIFIED");
    assert.equal(receipt.manifest, before.manifest);
    assert.equal(receipt.archiveCount, 1);
    assert.equal(receipt.productionMutation, false);
    assert.equal(receipt.activation, false);
    assert.equal(raw.includes("synthetic log"), false);
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
    const original = fs.readFileSync(output);
    assert.throws(() => run(output), /DRAINED_SHADOW_QUALIFICATION_DENIED/);
    assert.deepEqual(fs.readFileSync(output), original);
    assert.throws(
      () => run(path.join(f.root, "shadow.sqlite")),
      /DRAINED_SHADOW_QUALIFICATION_DENIED/,
    );
    assert.deepEqual(captureDrainedJournalArchive(f.root).receipt, before);
  },
);
