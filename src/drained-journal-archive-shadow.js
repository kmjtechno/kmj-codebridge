import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { DurableJobArchive } from "./job-archive.js";

const MAX_JOBS = 1000;
const MAX_ARCHIVE = 10000;
const MAX_BYTES = 64 * 1024 * 1024;
const TERMINAL = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);
const ID = /^[A-Za-z0-9-]{1,128}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[a-f0-9]{64}$/;
const fail = (reason) => {
  throw new Error(reason);
};
const digest = (value) => createHash("sha256").update(value).digest("hex");

function sameStat(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.uid === b.uid &&
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function privateDir(directory) {
  if (
    process.platform !== "linux" ||
    typeof process.getuid !== "function" ||
    !path.isAbsolute(directory) ||
    fs.realpathSync(directory) !== path.resolve(directory)
  )
    fail("DRAINED_SNAPSHOT_DIRECTORY_UNTRUSTED");
  const stat = fs.lstatSync(directory, { bigint: true });
  if (
    !stat.isDirectory() ||
    stat.uid !== BigInt(process.getuid()) ||
    (stat.mode & 0o077n) !== 0n
  )
    fail("DRAINED_SNAPSHOT_DIRECTORY_UNTRUSTED");
  return stat;
}

function names(directory, limit) {
  const result = [];
  const handle = fs.opendirSync(directory);
  try {
    for (let entry; (entry = handle.readSync()) !== null; ) {
      result.push(entry.name);
      if (result.length > limit) fail("DRAINED_SNAPSHOT_ENTRY_LIMIT");
    }
  } finally {
    handle.closeSync();
  }
  return result.sort();
}

function privateBytes(filename, limit) {
  const before = fs.lstatSync(filename, { bigint: true });
  const safe = (stat) =>
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.uid === BigInt(process.getuid()) &&
    (stat.mode & 0o077n) === 0n &&
    stat.size > 0n &&
    stat.size <= BigInt(limit);
  if (!safe(before)) fail("DRAINED_SNAPSHOT_FILE_UNTRUSTED");
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDONLY |
      fs.constants.O_NOFOLLOW |
      fs.constants.O_NONBLOCK,
  );
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!safe(opened) || !sameStat(before, opened))
      fail("DRAINED_SNAPSHOT_FILE_CHANGED");
    const bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (n < 1) fail("DRAINED_SNAPSHOT_FILE_CHANGED");
      offset += n;
    }
    if (
      fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length) !== 0 ||
      !sameStat(opened, fs.fstatSync(fd, { bigint: true })) ||
      !sameStat(opened, fs.lstatSync(filename, { bigint: true }))
    )
      fail("DRAINED_SNAPSHOT_FILE_CHANGED");
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function json(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    fail("DRAINED_SNAPSHOT_JSON_INVALID");
  }
}

function jobIdentity(record, id, kind) {
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    record.id !== id ||
    !ID.test(id) ||
    typeof record.project !== "string" ||
    !PROJECT.test(record.project) ||
    !TERMINAL.has(record.state) ||
    typeof record.gate !== "string" ||
    record.gate.length < 1 ||
    record.gate.length > 128 ||
    (record.key !== undefined &&
      (typeof record.key !== "string" ||
        record.key.length < 1 ||
        record.key.length > 128 ||
        typeof record.fingerprint !== "string" ||
        !SHA.test(record.fingerprint))) ||
    (kind === "archive" && record.key === undefined) ||
    (record.fingerprint !== undefined &&
      (typeof record.fingerprint !== "string" ||
        !SHA.test(record.fingerprint)))
  )
    fail("DRAINED_SNAPSHOT_JOB_INVALID");
  return {
    id,
    project: record.project,
    key: record.key ?? null,
    fingerprint: record.fingerprint ?? null,
    state: record.state,
    gate: record.gate,
  };
}

function inventory(root) {
  const rootBefore = privateDir(root);
  const rootNames = names(root, MAX_JOBS + 1);
  const activeNames = rootNames.filter((name) => name.endsWith(".json"));
  const hasArchive = rootNames.includes("job-archive");
  if (
    activeNames.length > MAX_JOBS ||
    rootNames.length !== activeNames.length + Number(hasArchive)
  )
    fail("DRAINED_SNAPSHOT_UNRECONCILED_ENTRY");

  const archiveDir = path.join(root, "job-archive");
  const archiveBefore = hasArchive ? privateDir(archiveDir) : null;
  const archiveNames = hasArchive ? names(archiveDir, MAX_ARCHIVE + 1) : [];
  if (
    hasArchive &&
    (!archiveNames.includes(".hmac-key") ||
      archiveNames.some(
        (name) => name !== ".hmac-key" && !/^[A-Za-z0-9-]{1,128}\.entry$/.test(name),
      ))
  )
    fail("DRAINED_SNAPSHOT_UNRECONCILED_ARCHIVE");

  let total = 0;
  const entries = [];
  const byId = new Map();
  const byKey = new Map();
  function add(kind, name, bytes, record) {
    total += bytes.length;
    if (total > MAX_BYTES) fail("DRAINED_SNAPSHOT_BYTE_LIMIT");
    const id = name.slice(0, kind === "journal" ? -5 : -6);
    const identity = jobIdentity(record, id, kind);
    const previous = byId.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(identity))
      fail("DRAINED_SNAPSHOT_OVERLAP_CONFLICT");
    if (identity.key !== null) {
      const key = JSON.stringify([identity.project, identity.key]);
      if (byKey.has(key) && byKey.get(key) !== id)
        fail("DRAINED_SNAPSHOT_REQUEST_KEY_CONFLICT");
      byKey.set(key, id);
    }
    byId.set(id, identity);
    entries.push({
      kind,
      name,
      ...identity,
      bytes,
      sha: digest(bytes),
    });
  }

  for (const name of activeNames) {
    if (!/^[A-Za-z0-9-]{1,128}\.json$/.test(name))
      fail("DRAINED_SNAPSHOT_JOB_INVALID");
    const bytes = privateBytes(path.join(root, name), 128 * 1024);
    add("journal", name, bytes, json(bytes));
  }
  if (hasArchive) {
    // Reuse the existing authenticated archive reader. Never expose, copy or
    // persist the HMAC key in the shadow DB. It remains in the protected
    // source/backup and is required for an actual archive restore.
    const archive = new DurableJobArchive(root, { maxEntries: MAX_ARCHIVE });
    try {
      for (const name of archiveNames) {
        if (name === ".hmac-key") continue;
        const bytes = privateBytes(path.join(archiveDir, name), 4096);
        const container = json(bytes);
        const record = archive.get(name.slice(0, -6));
        if (!record || !container?.record)
          fail("DRAINED_SNAPSHOT_ARCHIVE_INVALID");
        const { output, outputAvailable, archived, ...verified } = record;
        if (
          Object.keys(container).length !== 2 ||
          JSON.stringify(verified) !== JSON.stringify(container.record) ||
          typeof container.mac !== "string" ||
          !SHA.test(container.mac) ||
          !timingSafeEqual(
            createHmac("sha256", archive.secret)
              .update(JSON.stringify(container.record))
              .digest(),
            Buffer.from(container.mac, "hex"),
          )
        )
          fail("DRAINED_SNAPSHOT_ARCHIVE_INVALID");
        add("archive", name, bytes, container.record);
      }
      if (archive.count() !== archiveNames.length - 1)
        fail("DRAINED_SNAPSHOT_ARCHIVE_CHANGED");
    } finally {
      archive.secret?.fill(0);
    }
  }

  if (
    !sameStat(rootBefore, privateDir(root)) ||
    JSON.stringify(rootNames) !== JSON.stringify(names(root, MAX_JOBS + 1)) ||
    (hasArchive &&
      (!sameStat(archiveBefore, privateDir(archiveDir)) ||
        JSON.stringify(archiveNames) !==
          JSON.stringify(names(archiveDir, MAX_ARCHIVE + 1))))
  )
    fail("DRAINED_SNAPSHOT_CHANGED");
  const journalCount = activeNames.length;
  const archiveCount = entries.length - journalCount;
  const manifest = digest(
    JSON.stringify(entries.map(({ kind, name, sha }) => [kind, name, sha])),
  );
  return {
    entries,
    receipt: {
      journalCount,
      archiveCount,
      uniqueJobs: byId.size,
      overlapCount: entries.length - byId.size,
      requestKeys: byKey.size,
      manifest,
      activation: false,
    },
  };
}

// Caller must provide a private, independently drained COPY of the jobs
// directory. A double observation detects changes but does not prove a
// live writer was stopped. The live JobRunner is never constructed.
export function captureDrainedJournalArchive(root) {
  const first = inventory(root);
  const second = inventory(root);
  if (JSON.stringify(first.receipt) !== JSON.stringify(second.receipt))
    fail("DRAINED_SNAPSHOT_CHANGED");
  return second;
}

export function verifyDrainedJournalArchiveShadow(db, snapshot) {
  const check = db.prepare("PRAGMA quick_check").all();
  if (check.length !== 1 || check[0].quick_check !== "ok")
    fail("DRAINED_SHADOW_INTEGRITY");
  const metadata = db.prepare("SELECT receipt FROM shadow_receipt").all();
  if (
    metadata.length !== 1 ||
    metadata[0].receipt !== JSON.stringify(snapshot.receipt)
  )
    fail("DRAINED_SHADOW_MANIFEST_MISMATCH");
  const rows = db
    .prepare(
      "SELECT kind, name, id, project, request_key, fingerprint, state, gate, bytes, sha FROM shadow_entries ORDER BY kind DESC, name",
    )
    .all();
  if (rows.length !== snapshot.entries.length)
    fail("DRAINED_SHADOW_COUNT_MISMATCH");
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const expected = snapshot.entries[i];
    if (
      row.kind !== expected.kind ||
      row.name !== expected.name ||
      row.id !== expected.id ||
      row.project !== expected.project ||
      row.request_key !== expected.key ||
      row.fingerprint !== expected.fingerprint ||
      row.state !== expected.state ||
      row.gate !== expected.gate ||
      row.sha !== expected.sha ||
      digest(row.bytes) !== row.sha ||
      !Buffer.from(row.bytes).equals(expected.bytes)
    )
      fail("DRAINED_SHADOW_RECORD_MISMATCH");
  }
  return { ...snapshot.receipt, verified: true };
}

// Single transaction across active journal bytes AND archived tombstones.
// This is never the authoritative job store, and does not restore a key.
export function importDrainedJournalArchiveShadow(db, snapshot) {
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE shadow_entries (
        kind TEXT NOT NULL CHECK(kind IN ('journal', 'archive')),
        name TEXT NOT NULL,
        id TEXT NOT NULL,
        project TEXT NOT NULL,
        request_key TEXT,
        fingerprint TEXT,
        state TEXT NOT NULL,
        gate TEXT NOT NULL,
        bytes BLOB NOT NULL,
        sha TEXT NOT NULL,
        PRIMARY KEY(kind, name),
        UNIQUE(kind, project, request_key)
      ) STRICT;
      CREATE TABLE shadow_receipt (receipt TEXT NOT NULL) STRICT;
    `);
    const insert = db.prepare(
      "INSERT INTO shadow_entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const row of snapshot.entries)
      insert.run(
        row.kind,
        row.name,
        row.id,
        row.project,
        row.key,
        row.fingerprint,
        row.state,
        row.gate,
        row.bytes,
        row.sha,
      );
    db.prepare("INSERT INTO shadow_receipt VALUES (?)").run(
      JSON.stringify(snapshot.receipt),
    );
    const receipt = verifyDrainedJournalArchiveShadow(db, snapshot);
    db.exec("COMMIT");
    return receipt;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
