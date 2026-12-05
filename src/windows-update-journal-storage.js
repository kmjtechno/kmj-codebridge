import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  finishWindowsUpdateJournal,
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "./windows-update-journal.js";

const NAME = "update-journal.jsonl";
const LIMIT = 1024 * 1024;
const RECORD_LIMIT = 4096;

function reject() {
  throw new Error("WINDOWS_UPDATE_JOURNAL_STORAGE_UNTRUSTED");
}

function sameFile(left, right) {
  return (
    left.isFile() &&
    right.isFile() &&
    left.nlink === 1n &&
    right.nlink === 1n &&
    left.dev === right.dev &&
    left.ino === right.ino
  );
}

function trustedPath(root) {
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.resolve(root) !== root
  )
    reject();
  for (let current = root; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(root)) !== fold(root)) reject();
  return path.join(root, NAME);
}

function validateTransition(previous, next) {
  let expected;
  if (previous.state === "READY" && next.state === "PENDING") {
    expected = reserveWindowsUpdateJournal(previous, next.candidate);
  } else if (
    previous.state === "PENDING" &&
    (next.state === "READY" || next.state === "ROLLED_BACK")
  ) {
    expected = finishWindowsUpdateJournal(previous, {
      state: next.state === "READY" ? "ACTIVATED" : "ROLLED_BACK",
      active: next.active,
      device: next.device,
      project: next.project,
    });
  } else {
    reject();
  }
  if (JSON.stringify(expected) !== JSON.stringify(next)) reject();
}

function readSnapshot(fd, target) {
  const before = fs.fstatSync(fd, { bigint: true });
  if (
    !sameFile(before, fs.lstatSync(target, { bigint: true })) ||
    before.size < 1n ||
    before.size > BigInt(LIMIT)
  )
    reject();
  const bytes = Buffer.alloc(Number(before.size));
  for (let offset = 0; offset < bytes.length;) {
    const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
    if (count <= 0) reject();
    offset += count;
  }
  const after = fs.fstatSync(fd, { bigint: true });
  if (
    !sameFile(before, after) ||
    !sameFile(after, fs.lstatSync(target, { bigint: true })) ||
    after.size !== before.size ||
    after.mtimeNs !== before.mtimeNs
  )
    reject();
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes) || !text.endsWith("\n"))
    reject();
  const lines = text.slice(0, -1).split("\n");
  if (lines.length > RECORD_LIMIT) reject();
  let previous;
  let activeReservation = null;
  for (const line of lines) {
    let row;
    try {
      row = parseWindowsUpdateJournal(JSON.parse(line));
    } catch {
      reject();
    }
    if (JSON.stringify(row) !== line) reject();
    if (previous) {
      if (row.nativeBootstrap) reject();
      validateTransition(previous, row);
      if (previous.state === "PENDING" && row.state === "READY") {
        activeReservation = previous.candidate.nativePairManifestSha256
          ? previous.candidate
          : null;
      }
    } else {
      if (row.state !== "READY") reject();
      // A signed genesis is a historical identity, not runtime attestation.
      activeReservation = row.nativeBootstrap ?? null;
    }
    previous = row;
  }
  return {
    bytes,
    row: previous,
    activeReservation,
    records: lines.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function withExistingJournal(root, writable, use) {
  const target = trustedPath(root);
  const original = fs.lstatSync(target, { bigint: true });
  if (!original.isFile() || original.nlink !== 1n) reject();
  const fd = fs.openSync(target, writable ? "r+" : "r");
  try {
    if (!sameFile(original, fs.fstatSync(fd, { bigint: true }))) reject();
    return use(fd, target);
  } finally {
    fs.closeSync(fd);
  }
}

// Local-only storage primitive. The native adapter must hold the exclusive
// update lock and independently verify root/file ACLs and process identity.
// The existing journal must have been provisioned by the trusted owner.
// Never create, truncate, repair, delete or replace a journal here.
export function readWindowsUpdateJournalFile(privateRoot) {
  return withExistingJournal(privateRoot, false, (fd, target) => {
    const snapshot = readSnapshot(fd, target);
    return {
      row: snapshot.row,
      sha256: snapshot.sha256,
      records: snapshot.records,
      fileSyncVerified: false,
      durable: false,
    };
  });
}

// Read the exact native identities from validated history, not directory names.
// Initial READY alone cannot attest an accepted native slot. A rolled-back
// candidate is not eligible for selection. No ACL or durability claim.
export function readWindowsNativeRetainedIdentities(privateRoot) {
  return withExistingJournal(privateRoot, false, (fd, target) => {
    const snapshot = readSnapshot(fd, target);
    const { row, activeReservation, sha256 } = snapshot;
    return {
      sha256,
      device: row.device,
      project: row.project,
      state: row.state,
      active: activeReservation,
      pending: row.state === "PENDING" ? row.candidate : null,
    };
  });
}

// Append a single validated state transition to the same existing inode.
// A partial write, sync failure or ambiguous readback remains a blocker;
// never retry or truncate it automatically. File fsync/readback is not
// independent native power-loss/ACL attestation.
export function appendWindowsUpdateJournalFile(privateRoot, expectedSha, next) {
  return withExistingJournal(privateRoot, true, (fd, target) => {
    const before = readSnapshot(fd, target);
    if (before.sha256 !== expectedSha || before.records >= RECORD_LIMIT)
      reject();
    const row = parseWindowsUpdateJournal(next);
    validateTransition(before.row, row);
    const line = Buffer.from(JSON.stringify(row) + "\n", "utf8");
    if (before.bytes.length + line.length > LIMIT) reject();
    // Reserve room for either terminal outcome before consuming a sequence.
    // The rollback record retains the candidate and may be larger than READY.
    if (row.state === "PENDING") {
      if (before.records + 2 > RECORD_LIMIT) reject();
      for (const state of ["ACTIVATED", "ROLLED_BACK"]) {
        const outcome = finishWindowsUpdateJournal(row, {
          state,
          active: state === "ACTIVATED" ? row.candidate : row.active,
          device: row.device,
          project: row.project,
        });
        const outcomeBytes = Buffer.byteLength(JSON.stringify(outcome) + "\n");
        if (before.bytes.length + line.length + outcomeBytes > LIMIT) reject();
      }
    }
    const written = fs.writeSync(fd, line, 0, line.length, before.bytes.length);
    if (written !== line.length) reject();
    fs.fsyncSync(fd);
    const after = readSnapshot(fd, target);
    if (
      !after.bytes.equals(Buffer.concat([before.bytes, line])) ||
      after.records !== before.records + 1
    )
      reject();
    return {
      row: after.row,
      sha256: after.sha256,
      records: after.records,
      fileSyncVerified: true,
      durable: false,
    };
  });
}
