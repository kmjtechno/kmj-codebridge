import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const NAME = "windows-update-drain.json";

function reject() {
  throw new Error("WINDOWS_DRAIN_REQUEST_UNTRUSTED");
}

function validateRoot(root) {
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.resolve(root) !== root
  )
    reject();
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  for (let current = root; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  if (fold(fs.realpathSync.native(root)) !== fold(root)) reject();
  return fs.lstatSync(root, { bigint: true });
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

// Trusted local updater only, under its existing exclusive transaction lock.
// The native caller independently admits the fixed agent-state ACL and
// authenticated job/rig scope. No gateway or remote project command may
// invoke this primitive. A partial write intentionally leaves admission
// closed; never overwrite, repair or remove an existing marker here.
export function createWindowsDrainRequest(stateDir) {
  const root = validateRoot(stateDir);
  const target = path.join(stateDir, NAME);
  const request = { schema: 1, phase: "drain", token: randomUUID() };
  const bytes = Buffer.from(JSON.stringify(request) + "\n", "utf8");
  let fd;
  try {
    fd = fs.openSync(target, "wx+", 0o600);
  } catch (error) {
    if (error?.code === "EEXIST")
      throw new Error("WINDOWS_DRAIN_REQUEST_ALREADY_EXISTS");
    throw error;
  }
  try {
    const first = fs.fstatSync(fd, { bigint: true });
    if (!first.isFile() || first.nlink !== 1n || first.size !== 0n) reject();
    if (!sameFile(first, fs.lstatSync(target, { bigint: true }))) reject();
    if (fs.writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) reject();
    fs.fsyncSync(fd);
    const readback = Buffer.alloc(bytes.length);
    if (fs.readSync(fd, readback, 0, readback.length, 0) !== bytes.length)
      reject();
    const current = fs.fstatSync(fd, { bigint: true });
    const linked = fs.lstatSync(target, { bigint: true });
    if (
      !sameFile(root, validateRoot(stateDir)) ||
      !sameFile(first, current) ||
      !sameFile(current, linked) ||
      !linked.isFile() ||
      current.nlink !== 1n ||
      linked.nlink !== 1n ||
      current.size !== BigInt(bytes.length) ||
      current.size !== linked.size ||
      current.mtimeNs !== linked.mtimeNs ||
      !readback.equals(bytes)
    )
      reject();
    return {
      state: "DRAIN_REQUEST_WRITTEN",
      request,
      fileSyncVerified: true,
      admissionClosedVerified: false,
      nativeActivationVerified: false,
      restartAuthorized: false,
    };
  } finally {
    fs.closeSync(fd);
  }
}
