import fs from "node:fs";
import path from "node:path";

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
  const result = await operation();
  validatePrivateRoot(privateRoot);
  const after = fs.lstatSync(lock, { bigint: true });
  if (
    !after.isDirectory() ||
    after.isSymbolicLink() ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  )
    throw new Error("WINDOWS_UPDATE_LOCK_IDENTITY_CHANGED");
  // Only remove our empty lock directory after a successful callback. Never
  // recursively delete a failed transaction or another process's files.
  fs.rmdirSync(lock);
  return result;
}
