import fs from "node:fs";
import path from "node:path";
import { verifyWindowsDrainReceipt } from "./windows-drain-receipt.js";

function invalid() {
  throw new Error("WINDOWS_DRAIN_OBSERVATION_UNTRUSTED");
}

function snapshot(root, name) {
  const target = path.join(root, name);
  let before;
  try {
    before = fs.lstatSync(target, { bigint: true });
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const valid = (s) =>
    s.isFile() &&
    !s.isSymbolicLink() &&
    s.nlink === 1n &&
    s.size > 0n &&
    s.size <= 4096n;
  const same = (a, b) =>
    valid(a) &&
    valid(b) &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs;
  if (!valid(before)) invalid();
  const fd = fs.openSync(
    target,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    if (!same(before, fs.fstatSync(fd, { bigint: true }))) invalid();
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = fs.readSync(
        fd,
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (count <= 0) invalid();
      offset += count;
    }
    if (
      !same(before, fs.fstatSync(fd, { bigint: true })) ||
      !same(before, fs.lstatSync(target, { bigint: true }))
    )
      invalid();
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes)) invalid();
    const value = JSON.parse(text);
    if (JSON.stringify(value) + "\n" !== text) invalid();
    return { before, value, text };
  } finally {
    fs.closeSync(fd);
  }
}

function stable(a, b) {
  return (
    a !== null &&
    b !== null &&
    a.text === b.text &&
    a.before.dev === b.before.dev &&
    a.before.ino === b.before.ino &&
    a.before.mtimeNs === b.before.mtimeNs &&
    a.before.ctimeNs === b.before.ctimeNs
  );
}

// Read-only local composition, under the exclusive updater lock. The native
// caller must independently admit this fixed state directory and its ACLs,
// and obtain live process/agent-lock evidence inside the observation window.
// This does not create/remove markers or authorize a restart.
export async function observeWindowsLocalDrain(
  stateDir,
  expectedRequest,
  readNativeEvidence,
) {
  if (
    typeof stateDir !== "string" ||
    !path.isAbsolute(stateDir) ||
    path.resolve(stateDir) !== stateDir ||
    typeof readNativeEvidence !== "function"
  )
    invalid();
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(stateDir)) !== fold(stateDir)) invalid();
  for (let current = stateDir; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) invalid();
    if (path.dirname(current) === current) break;
  }
  const rootBefore = fs.lstatSync(stateDir, { bigint: true });
  const request = snapshot(stateDir, "windows-update-drain.json");
  if (!request || request.text !== JSON.stringify(expectedRequest) + "\n")
    invalid();
  const receipt = snapshot(stateDir, "windows-update-drained.json");
  if (!receipt)
    return {
      state: "DRAIN_RECEIPT_PENDING",
      cooperativeReceiptVerified: false,
      nativeActivationVerified: false,
      restartAuthorized: false,
    };
  const native = await readNativeEvidence();
  const rootAfter = fs.lstatSync(stateDir, { bigint: true });
  if (
    !rootAfter.isDirectory() ||
    rootAfter.isSymbolicLink() ||
    rootBefore.dev !== rootAfter.dev ||
    rootBefore.ino !== rootAfter.ino ||
    !stable(request, snapshot(stateDir, "windows-update-drain.json")) ||
    !stable(receipt, snapshot(stateDir, "windows-update-drained.json"))
  )
    invalid();
  if (receipt.before.mtimeNs < request.before.mtimeNs) invalid();
  return verifyWindowsDrainReceipt(request.value, receipt.value, native);
}
