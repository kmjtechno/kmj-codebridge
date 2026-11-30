// Reviewed V3-only transaction fence. Shares the exact V2 nonroot signer lock.
// This cannot authorize signing, publish bytes or install an account service.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const V2_V3_SIGNER_ACCOUNT = "kmjsigner";
export const V2_V3_SIGNER_HOME = "/home/kmjsigner";
export const V2_V3_SIGNER_DIR =
  "/home/kmjsigner/.local/state/kmj-codebridge/auto-sign";
export const V2_V3_SIGNER_LOCK = path.posix.join(
  V2_V3_SIGNER_DIR,
  "single-flight.lock",
);
const blocked = () => {
  throw Error("V3_SHARED_SIGNER_FENCE_REQUIRED");
};

export function requireOwnerSignerIdentity({
  platform = process.platform,
  uid = process.getuid?.(),
  user = os.userInfo(),
  home = os.homedir(),
} = {}) {
  if (
    platform !== "linux" ||
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    user?.uid !== uid ||
    user?.username !== V2_V3_SIGNER_ACCOUNT ||
    user?.homedir !== V2_V3_SIGNER_HOME ||
    home !== V2_V3_SIGNER_HOME
  )
    blocked();
  return uid;
}

// Filesystem seam for deterministic Linux tests, NOT the production entrypoint.
// Caller-selected paths are never accepted by withOwnerSignerFence.
export function withPrivateSignerFence({
  filesystem,
  directory,
  parentDirs,
  ownerUid,
  operation,
}) {
  if (
    typeof directory !== "string" ||
    !path.posix.isAbsolute(directory) ||
    path.posix.normalize(directory) !== directory ||
    !Array.isArray(parentDirs) ||
    !Number.isSafeInteger(ownerUid) ||
    ownerUid <= 0 ||
    typeof operation !== "function" ||
    !filesystem
  )
    blocked();
  const statDir = (file, uid, privateOnly) => {
    try {
      const info = filesystem.lstatSync(file);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.uid !== uid ||
        (info.mode & 0o022) !== 0 ||
        (privateOnly && (info.mode & 0o077) !== 0) ||
        filesystem.realpathSync(file) !== file
      )
        blocked();
      return info;
    } catch {
      // Never disclose a private signer path or account name in an OS error.
      blocked();
    }
  };
  for (const parent of parentDirs) {
    if (
      !parent ||
      typeof parent.path !== "string" ||
      typeof parent.privateOnly !== "boolean" ||
      !Number.isSafeInteger(parent.uid) ||
      parent.uid < 0
    )
      blocked();
    statDir(parent.path, parent.uid, parent.privateOnly);
  }
  const before = statDir(directory, ownerUid, true);
  let dirFd;
  let lockFd;
  let ownsLock = false;
  try {
    dirFd = filesystem.openSync(
      directory,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    const current = filesystem.fstatSync(dirFd);
    if (
      !current.isDirectory() ||
      current.uid !== ownerUid ||
      (current.mode & 0o077) !== 0 ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    )
      blocked();
    const lockPath = path.posix.join(directory, "single-flight.lock");
    lockFd = filesystem.openSync(
      lockPath,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
    ownsLock = true;
    const acquired = filesystem.fstatSync(lockFd);
    if (
      !acquired.isFile() ||
      acquired.uid !== ownerUid ||
      acquired.nlink !== 1 ||
      (acquired.mode & 0o077) !== 0
    )
      blocked();
    filesystem.writeSync(lockFd, String(process.pid));
    filesystem.fsyncSync(lockFd);
    filesystem.closeSync(lockFd);
    lockFd = undefined;
    // Fence is durable BEFORE the first V3 use of source/signature bytes.
    filesystem.fsyncSync(dirFd);
    const result = operation();
    // Async work may silently release a fence before it finishes; prohibit it.
    if (result && typeof result.then === "function") blocked();
    const held = filesystem.lstatSync(lockPath);
    const still = filesystem.fstatSync(dirFd);
    if (
      !held.isFile() ||
      held.isSymbolicLink() ||
      held.uid !== ownerUid ||
      held.nlink !== 1 ||
      held.dev !== acquired.dev ||
      held.ino !== acquired.ino ||
      (held.mode & 0o077) !== 0 ||
      still.uid !== ownerUid ||
      still.dev !== before.dev ||
      still.ino !== before.ino
    )
      blocked();
    filesystem.unlinkSync(lockPath);
    ownsLock = false;
    filesystem.fsyncSync(dirFd);
    return result;
  } catch {
    // A failed or interrupted V3 operation retains its lock. Never unlink an
    // existing V2 lock or auto-clear an uncertain failed signing transaction.
    blocked();
  } finally {
    if (lockFd !== undefined) filesystem.closeSync(lockFd);
    if (dirFd !== undefined) filesystem.closeSync(dirFd);
    if (ownsLock) {
      // Sticky lock deliberately remains for owner reconciliation.
    }
  }
}

export function withOwnerSignerFence(operation) {
  const uid = requireOwnerSignerIdentity();
  const parents = [
    { path: "/", uid: 0, privateOnly: false },
    { path: "/home", uid: 0, privateOnly: false },
    { path: V2_V3_SIGNER_HOME, uid, privateOnly: false },
    { path: V2_V3_SIGNER_HOME + "/.local", uid, privateOnly: true },
    { path: V2_V3_SIGNER_HOME + "/.local/state", uid, privateOnly: true },
    {
      path: V2_V3_SIGNER_HOME + "/.local/state/kmj-codebridge",
      uid,
      privateOnly: true,
    },
  ];
  return withPrivateSignerFence({
    filesystem: fs,
    directory: V2_V3_SIGNER_DIR,
    parentDirs: parents,
    ownerUid: uid,
    operation,
  });
}
