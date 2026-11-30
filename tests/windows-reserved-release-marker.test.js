import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeWindowsReservedReleaseMarker } from "../src/windows-reserved-release-marker.js";
import { reserveWindowsUpdateJournal } from "../src/windows-update-journal.js";
import { readWindowsUpdateJournalFile } from "../src/windows-update-journal-storage.js";
import { runtimeRevision } from "../src/runtime-revision.js";

function fixture(t, pending = true) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-marker-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baseline = {
    schema: 1,
    state: "READY",
    device: "kmj-kmj-calibration-studio-desktop-5fvjmet",
    project: "kmj-calibration-studio",
    active: { sequence: 52, revision: "a".repeat(40) },
    highestAcceptedSequence: 52,
  };
  const candidate = {
    sequence: 58,
    revision: "b".repeat(40),
    manifestSha256: "c".repeat(64),
    archiveSha256: "d".repeat(64),
    archiveBytes: 2048,
  };
  const name = "candidate-" + candidate.revision + "-Ab12Cd";
  const stage = path.join(root, "stages", name);
  fs.mkdirSync(stage, { recursive: true });
  fs.mkdirSync(path.join(root, "update-transaction.lock"));
  const journal = path.join(root, "update-journal.jsonl");
  const row = pending
    ? reserveWindowsUpdateJournal(baseline, candidate)
    : null;
  fs.writeFileSync(
    journal,
    JSON.stringify(baseline) +
      "\n" +
      (row ? JSON.stringify(row) + "\n" : ""),
  );
  const snapshot = readWindowsUpdateJournalFile(root);
  const plan = {
    state: "NEW_SIGNED_RELEASE_CANDIDATE",
    runningRevision: baseline.active.revision,
    ...candidate,
  };
  return {
    root,
    stage,
    name,
    plan,
    sha: snapshot.sha256,
    marker: path.join(stage, ".codebridge-release.json"),
  };
}

test("reserved marker is exclusive, exact and not live activation evidence", (t) => {
  const f = fixture(t);
  const result = writeWindowsReservedReleaseMarker(
    f.root,
    f.name,
    f.sha,
    f.plan,
  );
  assert.equal(result.state, "RESERVED_RELEASE_MARKER_WRITTEN");
  assert.equal(result.markerReadbackVerified, true);
  assert.equal(result.markerFileSyncVerified, true);
  for (const key of [
    "nativeDurabilityVerified",
    "activationAttempted",
    "restartAuthorized",
    "healthyActivationVerified",
  ])
    assert.equal(result[key], false);
  assert.deepEqual(runtimeRevision(f.stage), {
    commit: f.plan.revision,
    source: "release-marker",
  });
  const before = fs.readFileSync(f.marker);
  const metadata = JSON.parse(before.toString("utf8"));
  assert.equal(metadata.sequence, f.plan.sequence);
  assert.equal(metadata.archiveSha256, f.plan.archiveSha256);
  assert.equal(metadata.manifestSha256, f.plan.manifestSha256);
  assert.equal(metadata.archiveBytes, f.plan.archiveBytes);
  assert.throws(() =>
    writeWindowsReservedReleaseMarker(f.root, f.name, f.sha, f.plan),
  );
  assert.deepEqual(fs.readFileSync(f.marker), before);
  assert.equal(readWindowsUpdateJournalFile(f.root).sha256, f.sha);
});

test("marker creation rejects unreserved, stale or mismatched evidence", (t) => {
  const ready = fixture(t, false);
  assert.throws(() =>
    writeWindowsReservedReleaseMarker(
      ready.root,
      ready.name,
      ready.sha,
      ready.plan,
    ),
  );
  assert.equal(fs.existsSync(ready.marker), false);
  const f = fixture(t);
  for (const patch of [
    { sequence: 59 },
    { archiveSha256: "e".repeat(64) },
    { manifestSha256: "e".repeat(64) },
    { archiveBytes: 1 },
    { runningRevision: "e".repeat(40) },
    { state: "CURRENT_ACCEPTED_REVISION" },
  ]) {
    assert.throws(() =>
      writeWindowsReservedReleaseMarker(f.root, f.name, f.sha, {
        ...f.plan,
        ...patch,
      }),
    );
  }
  assert.throws(() =>
    writeWindowsReservedReleaseMarker(
      f.root,
      f.name,
      "f".repeat(64),
      f.plan,
    ),
  );
  assert.throws(() =>
    writeWindowsReservedReleaseMarker(
      f.root,
      "../" + f.name,
      f.sha,
      f.plan,
    ),
  );
  assert.equal(fs.existsSync(f.marker), false);
  fs.rmdirSync(path.join(f.root, "update-transaction.lock"));
  assert.throws(() =>
    writeWindowsReservedReleaseMarker(f.root, f.name, f.sha, f.plan),
  );
  assert.equal(fs.existsSync(f.marker), false);
});
