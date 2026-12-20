import fs from "node:fs";
import path from "node:path";

const heldLocks = new WeakMap();

function validatePrivateRoot(root) {
  const reject = () => {
    throw new Error("WINDOWS_UPDATE_LOCK_ROOT_UNTRUSTED");
  };
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.resolve(root) !== root
  )
    reject();
  try {
    for (let current = root; ; current = path.dirname(current)) {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
      if (path.dirname(current) === current) break;
    }
    const normalize = (value) =>
      process.platform === "win32" ? value.toLowerCase() : value;
    if (normalize(fs.realpathSync.native(root)) !== normalize(root)) reject();
  } catch {
    reject();
  }
}

// A process-local capability cannot be reconstructed from a pathname or
// serialized over RPC. The owning callback may pass it to trusted helpers.
export function assertWindowsUpdateLockHeld(privateRoot, capability) {
  const held = heldLocks.get(capability);
  if (!held || held.root !== privateRoot)
    throw new Error("WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED");
  validatePrivateRoot(privateRoot);
  let after;
  try {
    after = fs.lstatSync(held.lock, { bigint: true });
  } catch {
    throw new Error("WINDOWS_UPDATE_LOCK_IDENTITY_CHANGED");
  }
  if (
    !after.isDirectory() ||
    after.isSymbolicLink() ||
    held.before.dev !== after.dev ||
    held.before.ino !== after.ino
  )
    throw new Error("WINDOWS_UPDATE_LOCK_IDENTITY_CHANGED");
}

// Local-only primitive. The caller must independently admit the fixed
// machine-level root ACL and process identity before entering this function.
// Never expose root or callback selection to a gateway or remote caller.
// A crash or failed transaction intentionally leaves a sticky lock. There is
// no age/PID override, automatic cleanup, activation or watermark mutation.
export async function withWindowsUpdateLock(privateRoot, operation) {
  validatePrivateRoot(privateRoot);
  if (typeof operation !== "function")
    throw new Error("WINDOWS_UPDATE_LOCK_OPERATION_REQUIRED");
  const lock = path.join(privateRoot, "update-transaction.lock");
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error?.code === "EEXIST")
      throw new Error("WINDOWS_UPDATE_LOCK_BUSY_OR_STALE");
    throw new Error("WINDOWS_UPDATE_LOCK_ACQUISITION_FAILED");
  }
  const before = fs.lstatSync(lock, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink())
    throw new Error("WINDOWS_UPDATE_LOCK_IDENTITY_CHANGED");
  const capability = Object.freeze({});
  heldLocks.set(capability, { root: privateRoot, lock, before });
  try {
    const result = await operation(capability);
    assertWindowsUpdateLockHeld(privateRoot, capability);
    // Only remove our empty lock directory after a successful callback. Never
    // recursively delete a failed transaction or another process's files.
    fs.rmdirSync(lock);
    return result;
  } finally {
    heldLocks.delete(capability);
  }
}
