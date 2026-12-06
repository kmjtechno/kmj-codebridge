import { createHash } from "node:crypto";

// Offline shadow import only. The caller supplies a fresh, protected local
// SQLite connection and bytes from a validated, drained journal snapshot.
// This module never opens a caller-selected path or changes old JSON files.
const MAX_RECORDS = 1000;
const MAX_RECORD_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const states = new Set([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateRecords(records) {
  if (!Array.isArray(records) || records.length > MAX_RECORDS)
    throw Error("SNAPSHOT_RECORD_LIMIT");
  const ids = new Set();
  const keys = new Map();
  let total = 0;
  const checked = [];
  for (const record of records) {
    if (!(record?.bytes instanceof Uint8Array))
      throw Error("SNAPSHOT_BYTES_REQUIRED");
    const bytes = Buffer.from(record.bytes);
    total += bytes.length;
    if (bytes.length > MAX_RECORD_BYTES || total > MAX_TOTAL_BYTES)
      throw Error("SNAPSHOT_SIZE_LIMIT");
    let job;
    try {
      job = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw Error("SNAPSHOT_INVALID_JSON");
    }
    if (
      !job ||
      !/^[A-Za-z0-9-]{1,128}$/.test(job.id ?? "") ||
      record.name !== job.id + ".json" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(job.project ?? "") ||
      !states.has(job.state) ||
      ids.has(job.id)
    )
      throw Error("SNAPSHOT_INVALID_RECORD");
    if (job.key !== undefined) {
      if (
        typeof job.key !== "string" ||
        job.key.length < 1 ||
        job.key.length > 128 ||
        typeof job.fingerprint !== "string" ||
        !job.fingerprint
      )
        throw Error("SNAPSHOT_INVALID_KEY");
      let projectKeys = keys.get(job.project);
      if (!projectKeys) {
        projectKeys = new Set();
        keys.set(job.project, projectKeys);
      }
      if (projectKeys.has(job.key)) throw Error("SNAPSHOT_DUPLICATE_KEY");
      projectKeys.add(job.key);
    }
    ids.add(job.id);
    checked.push({
      id: job.id,
      project: job.project,
      key: job.key ?? null,
      state: job.state,
      bytes,
      sha: digest(bytes),
    });
  }
  return checked;
}

function manifest(rows) {
  return digest(
    JSON.stringify(
      rows
        .map(({ id, sha }) => [id, sha])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  );
}

export function verifyLocalJournalSnapshot(db, records) {
  const expected = validateRecords(records);
  const check = db.prepare("PRAGMA quick_check").all();
  if (check.length !== 1 || check[0].quick_check !== "ok")
    throw Error("SNAPSHOT_SQLITE_INTEGRITY");
  const meta = db.prepare("SELECT count, digest FROM snapshot_meta").all();
  const rows = db
    .prepare(
      "SELECT id, project, request_key, state, bytes, sha FROM snapshot_jobs",
    )
    .all();
  const byId = new Map(expected.map((row) => [row.id, row]));
  if (
    meta.length !== 1 ||
    meta[0].count !== expected.length ||
    rows.length !== expected.length ||
    meta[0].digest !== manifest(expected)
  )
    throw Error("SNAPSHOT_MANIFEST_MISMATCH");
  for (const row of rows) {
    const original = byId.get(row.id);
    if (
      !original ||
      row.project !== original.project ||
      row.request_key !== original.key ||
      row.state !== original.state ||
      row.sha !== original.sha ||
      digest(row.bytes) !== row.sha ||
      !Buffer.from(row.bytes).equals(original.bytes)
    )
      throw Error("SNAPSHOT_RECORD_MISMATCH");
  }
  return {
    count: expected.length,
    digest: meta[0].digest,
    verified: true,
    activation: false,
  };
}

export function importLocalJournalSnapshot(db, records) {
  const rows = validateRecords(records);
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;");
  db.exec("BEGIN IMMEDIATE");
  try {
    // A second import refuses to replace a previously verified snapshot.
    db.exec(`
      CREATE TABLE snapshot_jobs (
        id TEXT PRIMARY KEY NOT NULL,
        project TEXT NOT NULL,
        request_key TEXT,
        state TEXT NOT NULL,
        bytes BLOB NOT NULL,
        sha TEXT NOT NULL,
        UNIQUE(project, request_key)
      ) STRICT;
      CREATE TABLE snapshot_meta (
        count INTEGER NOT NULL,
        digest TEXT NOT NULL
      ) STRICT;
    `);
    const insert = db.prepare(
      "INSERT INTO snapshot_jobs VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const row of rows)
      insert.run(row.id, row.project, row.key, row.state, row.bytes, row.sha);
    db.prepare("INSERT INTO snapshot_meta VALUES (?, ?)").run(
      rows.length,
      manifest(rows),
    );
    const receipt = verifyLocalJournalSnapshot(db, records);
    db.exec("COMMIT");
    return receipt;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
