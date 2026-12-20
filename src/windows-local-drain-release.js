import fs from "node:fs";
import path from "node:path";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";
import { verifyWindowsDrainReceipt } from "./windows-drain-receipt.js";
import { nativePairHealthMatches } from "./windows-update-recovery.js";

function reject() {
  throw new Error("WINDOWS_DRAIN_RESUME_UNVERIFIED");
}

function rootIdentity(root) {
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.resolve(root) !== root
  )
    reject();
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(root)) !== fold(root)) reject();
  for (let current = root; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  return fs.lstatSync(root, { bigint: true });
}

function sameIdentity(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

function marker(root, name, expected) {
  const target = path.join(root, name);
  const before = fs.lstatSync(target, { bigint: true });
  const bytes = Buffer.from(JSON.stringify(expected) + "\n", "utf8");
  if (
    bytes.length > 4096 ||
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size !== BigInt(bytes.length)
  )
    reject();
  const fd = fs.openSync(
    target,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    const observed = fs.fstatSync(fd, { bigint: true });
    if (!sameSnapshot(before, observed)) reject();
    const actual = Buffer.alloc(bytes.length);
    if (fs.readSync(fd, actual, 0, actual.length, 0) !== actual.length)
      reject();
    if (
      !actual.equals(bytes) ||
      !sameSnapshot(before, fs.fstatSync(fd, { bigint: true })) ||
      !sameSnapshot(before, fs.lstatSync(target, { bigint: true }))
    )
      reject();
    return { target, before };
  } finally {
    fs.closeSync(fd);
  }
}

function sameSnapshot(a, b) {
  return (
    b.isFile() &&
    !b.isSymbolicLink() &&
    b.nlink === 1n &&
    sameIdentity(a, b) &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

// Trusted local updater only, under its exclusive transaction lock and
// independently admitted ACLs. The native caller must exclusively own
// marker mutations and attest the durable terminal journal and live agent.
// No gateway input, stale-lock cleanup, restart, or journal repair here.
export async function releaseWindowsDrainAfterOutcome({
  stateDir,
  journalRoot,
  expectedJournalSha256,
  consumedSequence,
  request,
  receipt,
  readNativeEvidence,
}) {
  if (typeof readNativeEvidence !== "function") reject();
  const root = rootIdentity(stateDir);
  const before = readWindowsUpdateJournalFile(journalRoot);
  const row = before.row;
  if (
    before.sha256 !== expectedJournalSha256 ||
    before.records < 3 ||
    (row.state !== "READY" && row.state !== "ROLLED_BACK") ||
    row.highestAcceptedSequence !== consumedSequence
  )
    reject();
  const requestFile = marker(stateDir, "windows-update-drain.json", request);
  const receiptFile = marker(stateDir, "windows-update-drained.json", receipt);
  const native = await readNativeEvidence();
  const correlation = verifyWindowsDrainReceipt(request, receipt, native);
  if (
    correlation.cooperativeReceiptVerified !== true ||
    native.protectedJournalVerified !== true ||
    native.durableJournalVerified !== true ||
    native.journalSnapshotSha256 !== before.sha256 ||
    native.authenticated !== true ||
    native.catalogVerified !== true ||
    native.activeRuntimeIdentityVerified !== true ||
    native.device !== row.device ||
    native.project !== row.project ||
    native.sequence !== row.active.sequence ||
    native.revision !== row.active.revision ||
    native.admissionClosed !== true ||
    native.admissionOpen !== false ||
    native.activeJobs !== 0 ||
    native.queuedJobs !== 0 ||
    !nativePairHealthMatches(native, row.active)
  )
    reject();
  if (
    readWindowsUpdateJournalFile(journalRoot).sha256 !== before.sha256 ||
    !sameIdentity(root, rootIdentity(stateDir)) ||
    !sameSnapshot(
      requestFile.before,
      marker(stateDir, "windows-update-drain.json", request).before,
    ) ||
    !sameSnapshot(
      receiptFile.before,
      marker(stateDir, "windows-update-drained.json", receipt).before,
    )
  )
    reject();
  // Removing only this exact request reopens the cooperative gate. The
  // previous ACK is preserved for evidence and cannot match a new UUID.
  fs.unlinkSync(requestFile.target);
  try {
    fs.lstatSync(requestFile.target);
    reject();
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return {
    state: "DRAIN_MARKER_REMOVED",
    journalSnapshotSha256: before.sha256,
    admissionOpenVerified: false,
    restartAuthorized: false,
  };
}
